# Hebrow private server (PART 3)

The private half of Hebrow: a PocketBase schema, a Rust/Axum security gateway, and a
reproducible Docker deployment. **Nothing in this directory ships inside the browser
binary.** The client holds zero admin credentials or signing keys.

```
public-core (Tauri app)
   │ 1. PocketBase user auth (email + password)
   │ 2. POST /api/authorize  (Bearer PocketBase JWT) → 5-minute gateway JWT
   │ 3. Argon2id + AES-256-GCM locally, then PUT /api/sync with ciphertext
   ▼
hebrow-gateway (Axum, this directory)
   │ validates the PocketBase token via /auth-refresh
   │ uses server-side superuser credentials from env
   ▼
PocketBase (PikaPods, Compose, or any host)
   └── sync_blobs / devices / filter_meta
```

## Layout

| Path | Purpose |
| --- | --- |
| `pb_schema.json` | PocketBase collections + API rules + indexes (import via Admin UI). |
| `gateway/` | `hebrow-gateway` Axum binary. |
| `gateway/src/main.rs` | Token broker, sync relay, device registry, PocketBase client. |
| `gateway/Cargo.lock` | Committed lockfile; Docker builds with `--locked`. |
| `gateway/rust-toolchain.toml` | Pins the Rust 1.100 toolchain (MSRV 1.89). |
| `gateway/Dockerfile` | Multi-stage, non-root runtime image for Koyeb/Fly/Render/VPS. |
| `docker-compose.yml` | Local PocketBase + gateway stack. |
| `.env.example` | Gateway environment template. |
| `pb_public/` | PocketBase public files mount (empty by default). |

## Security model

1. **Zero client secrets.** The app authenticates directly with PocketBase. It never
   embeds `PB_ADMIN_*`, `GATEWAY_JWT_SECRET`, or a service token.
2. **Short-lived gateway tokens.** `POST /api/authorize` validates the PocketBase user
   token with PocketBase itself (`/api/collections/users/auth-refresh`) and returns an
   HS256 JWT with `exp` (default 300 s, clamped to 60–3600 s), `iss=hebrow-gateway`,
   `aud=hebrow-app`, and `sub=<PocketBase user id>`.
3. **Server-side scoping.** Every PocketBase admin call is filtered by the `sub` claim.
   A user can never read or mutate another user's rows through the gateway.
4. **E2EE before sync.** The client derives a 256-bit key from the master password with
   Argon2id (64 MiB, 3 iterations, 4 lanes) and encrypts with AES-256-GCM. The gateway
   validates the envelope (16-byte salt, 12-byte nonce, ≥16-byte ciphertext) and stores
   it verbatim. It **never decrypts**.
5. **Write path locked down.** In `pb_schema.json`, `sync_blobs` and `devices` have
   `createRule/updateRule/deleteRule = null` (superuser only — i.e. the gateway).
   `listRule/viewRule` allow a user to read only their own rows. `filter_meta` is
   publicly readable and admin-writable.
6. **Hardening.** Upstream redirects are disabled (no admin-token leakage), request
   bodies are size-limited, responses are `Cache-Control: no-store`, the release profile
   uses `panic=abort`, LTO, one codegen unit, and stripped symbols, and the container runs
   as UID/GID 10001.

### What the server can see

Metadata only: PocketBase user id, device id/name, payload kind (`session`, `bookmarks`,
`history`, `settings`, `notes`, …), ciphertext size, and timestamps. It cannot see URLs,
titles, history, or passwords.

## Quick start (Docker Compose)

Prerequisites: Docker Desktop / Docker Engine with Compose v2.

```bash
cd private-server
cp .env.example .env            # Windows: Copy-Item .env.example .env
docker compose up -d --build
```

Create the PocketBase superuser (first run only):

```bash
docker compose exec pocketbase /pocketbase superuser create admin@example.com 'CHANGE_ME_STRONG'
# If the image exposes the binary on PATH instead:
# docker compose exec pocketbase pocketbase superuser create admin@example.com 'CHANGE_ME_STRONG'
```

Now edit `.env`:

* `PB_ADMIN_EMAIL` / `PB_ADMIN_PASSWORD` — the superuser you just created.
* `GATEWAY_JWT_SECRET` — at least 32 characters, e.g. `openssl rand -hex 32`.
* `POCKETBASE_URL` — leave as `http://pocketbase:8090` for Compose (the gateway container
  resolves the service name). For a local non-Docker gateway, use
  `http://127.0.0.1:8090`.

Recreate the gateway, then import the schema:

```bash
docker compose up -d gateway
```

1. Open `http://localhost:8090/_/` and log in.
2. **Settings → Import collections →** paste `pb_schema.json` → **Review → Import**.
3. Open the built-in **users** collection and create an app account (email + password),
   or configure its `createRule` to allow sign-up. Keep email verification on in
   production.
4. Verify the stack:

```bash
curl http://localhost:8080/healthz
curl http://localhost:8080/readyz
```

`/healthz` is liveness; `/readyz` also pings PocketBase.

## Local gateway (no Docker)

```bash
# Terminal 1 — PocketBase
./pocketbase serve --http=127.0.0.1:8090

# Terminal 2 — gateway
cd private-server/gateway
cp ../.env.example .env         # edit it
cargo run --release
```

The binary is `target/release/hebrow-gateway` (`hebrow-gateway.exe` on Windows).
Rust 1.89+ is required (`rust-toolchain.toml` pins the 1.100 toolchain).

## Configuration

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `PORT` | no | `8080` | Used by Koyeb/Fly/Render. |
| `BIND_ADDR` | no | `0.0.0.0:$PORT` | Explicit `host:port` override. |
| `POCKETBASE_URL` | **yes** | — | `https://…` in production; no trailing slash. |
| `PB_ADMIN_EMAIL` | **yes** | — | PocketBase superuser email/identity. |
| `PB_ADMIN_PASSWORD` | **yes** | — | PocketBase superuser password. |
| `PB_USERS_COLLECTION` | no | `users` | Auth collection name. |
| `PB_SYNC_COLLECTION` | no | `sync_blobs` | Encrypted blob collection. |
| `PB_DEVICES_COLLECTION` | no | `devices` | Device metadata collection. |
| `GATEWAY_JWT_SECRET` | **yes** | — | ≥32 chars; HS256 signing key. Rotate periodically. |
| `GATEWAY_TOKEN_TTL` | no | `300` | Seconds, clamped 60–3600. |
| `ALLOWED_ORIGINS` | no | Tauri origins | Comma-separated CORS allowlist; `*` = any. |
| `MAX_BLOB_BYTES` | no | `2097152` | Max decoded ciphertext bytes (1 KiB–16 MiB). |
| `RUST_LOG` | no | `hebrow_gateway=info,tower_http=info` | `tracing` filter. |

The server fails fast if a required secret is missing, `POCKETBASE_URL` is not HTTP(S),
or `GATEWAY_JWT_SECRET` is shorter than 32 characters.

## API contract

All error responses use:

```json
{ "error": "unauthorized", "message": "invalid or expired gateway token" }
```

### `POST /api/authorize`

Exchange a PocketBase **user** JWT for a short-lived gateway JWT. Do not send a
superuser token here.

```http
POST /api/authorize
Authorization: Bearer <POCKETBASE_USER_JWT>
```

```json
{
  "token": "eyJhbGciOiJIUzI1NiIs…",
  "token_type": "Bearer",
  "expires_in": 300,
  "user": { "id": "a1b2c3d4e5f6g7h", "email": "user@example.com", "verified": true }
}
```

Client flow:

1. `POST {POCKETBASE_URL}/api/collections/users/auth-with-password`
   with `{ "identity": "...", "password": "..." }` → `{ "token": "...", "record": {...} }`.
2. `POST {GATEWAY_URL}/api/authorize` with that token.
3. Use the returned gateway token for every `/api/*` call. Refresh before `expires_in`
   elapses (the gateway token is not a PocketBase token and cannot be used against
   PocketBase).

### `PUT /api/sync` — upsert an encrypted blob

`(user, device_id, kind)` is unique. The gateway inserts or updates the matching row.

```http
PUT /api/sync
Authorization: Bearer <GATEWAY_JWT>
Content-Type: application/json
```

```json
{
  "device_id": "win-7f3a9c2e",
  "device_name": "Raza's PC",
  "kind": "session",
  "platform": "windows",
  "app_version": "1.0.0",
  "client_updated_at": "2026-11-30T12:34:56Z",
  "blob": {
    "version": 1,
    "salt": "MDEyMzQ1Njc4OWFiY2RlZg==",
    "nonce": "MDEyMzQ1Njc4OWFiY2RlZg==",
    "ciphertext": "…base64 ciphertext including the 16-byte GCM tag…"
  }
}
```

Response `200` (metadata only; the ciphertext is not echoed):

```json
{
  "record_id": "abc123def456ghi",
  "device_id": "win-7f3a9c2e",
  "device_name": "Raza's PC",
  "kind": "session",
  "blob_version": 1,
  "size_bytes": 48213,
  "client_updated_at": "2026-11-30T12:34:56Z",
  "server_updated_at": "2026-11-30T12:34:57.123Z"
}
```

Validation: `device_id` `[A-Za-z0-9_.:-]{1,128}`, `kind` `[A-Za-z0-9_-]{1,32}` (stored
lowercase), `client_updated_at` RFC3339 (≤40 chars), blob `version=1`, salt = 16 bytes,
nonce = 12 bytes, ciphertext ≥16 bytes and ≤ `MAX_BLOB_BYTES`.

### `GET /api/sync` — list the caller's blobs

```http
GET /api/sync?kind=session
GET /api/sync?device_id=win-7f3a9c2e
```

```json
{
  "count": 1,
  "items": [
    {
      "record_id": "abc123def456ghi",
      "device_id": "win-7f3a9c2e",
      "device_name": "Raza's PC",
      "kind": "session",
      "blob": { "version": 1, "salt": "…", "nonce": "…", "ciphertext": "…" },
      "blob_version": 1,
      "size_bytes": 48213,
      "client_updated_at": "2026-11-30T12:34:56Z",
      "server_updated_at": "2026-11-30T12:34:57.123Z"
    }
  ]
}
```

### `GET /api/sync/{device_id}` — read one device

Optional `?kind=bookmarks`. Returns `404` when the device has no blobs.

### `DELETE /api/sync/{device_id}` — delete a device's blobs

Optional `?kind=session` to delete a single payload kind.

```json
{ "device_id": "win-7f3a9c2e", "deleted": 2 }
```

### Devices

```http
GET  /api/devices
POST /api/devices
DELETE /api/devices/{device_id}
```

`POST /api/devices` body:

```json
{
  "device_id": "win-7f3a9c2e",
  "device_name": "Raza's PC",
  "platform": "windows",
  "app_version": "1.0.0"
}
```

`DELETE /api/devices/{device_id}` removes the device metadata **and** all of its sync
blobs. It returns `{ "device_id": "...", "deleted_sync_records": 2, "deleted_devices": 1 }`.

## EncryptedBlob contract (must stay stable)

```rust
pub struct EncryptedBlob {
    pub version: u8,     // 1
    pub salt: String,    // base64, 16 bytes
    pub nonce: String,   // base64, 12 bytes
    pub ciphertext: String, // base64, ciphertext || 16-byte GCM tag
}
```

This matches `public-core/src-tauri/src/encryption.rs`. Do not add fields without
bumping `version` and teaching both sides about it.

## PocketBase schema

`pb_schema.json` defines three collections:

* **`sync_blobs`** — unique `(user, device_id, kind)`, JSON `blob`, `blob_version`,
  `size_bytes`, `client_updated_at`, server `created`/`updated`.
* **`devices`** — unique `(user, device_id)`, label, platform, app version, `last_seen`.
* **`filter_meta`** — public adblock filter-list metadata (`name`, `url`, `format`,
  `version`, `sha256`, `size_bytes`, `enabled`). The gateway does not use it yet; it is
  the hook for serving compiled filter-list metadata to clients.

The schema references the built-in auth collection id `_pb_users_auth_`. If you renamed
the auth collection, update `collectionId` in the relation fields before importing.

The exact file was imported into PocketBase **v0.40.6** (including a repeat import) and
exercised through the gateway. Import via the Admin UI, or through the API with a
superuser token:

```bash
# body = {"collections": <the pb_schema.json array>, "deleteMissing": false}
curl -X PUT "$PB_URL/api/collections/import" \
  -H "Authorization: $PB_SUPERUSER_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @import-body.json
```

The import is idempotent; re-importing updates the three collections and keeps their IDs.

## Deployment

### Render (Dockerfile)

The live Hebrow gateway is deployed on Render:

* **URL:** <https://hebrow-gateway.onrender.com>
* **Health check:** <https://hebrow-gateway.onrender.com/healthz>
* Repository: `https://github.com/ItzRza/Hebrow`.
* Branch: `main`.
* Root directory: `private-server/gateway`.
* Dockerfile: `./Dockerfile`.
* Plan: `free`; runtime: Docker; port: `8080` (Render injects `PORT`).
* Env: `POCKETBASE_URL`, `PB_ADMIN_EMAIL`, `PB_ADMIN_PASSWORD`, `GATEWAY_JWT_SECRET`,
  `ALLOWED_ORIGINS`. Keep the password and JWT secret in Render's secret store.

The free Render instance may cold-start after inactivity; the client retries with a longer
timeout. The client's default endpoints are baked into `public-core/src/sync.ts`.

### PikaPods (PocketBase)

1. Create a **PocketBase** pod and attach a persistent volume.
2. Note the public URL and the admin credentials.
3. Open `https://<pod-host>/_/` and import `pb_schema.json`.
4. Enable open registration by setting the `users` collection `createRule` to `""`.
   The live deployment already has this enabled.
5. Point the gateway at the pod with `POCKETBASE_URL=https://<pod-host>`.
6. Keep PocketBase on HTTPS. The gateway should also be served over HTTPS.

### Shuttle

Shuttle does not run arbitrary Dockerfiles; it expects a Rust binary using
`#[shuttle_runtime::main]` and injects secrets through `SecretStore`. The gateway is a
standard Axum binary, so Koyeb/Fly/Render/VPS use the included Dockerfile directly. If
you specifically need Shuttle, wrap `build_router` in a Shuttle entry point and map its
secret store into the same environment variables — do not commit `Secrets.toml`.

### Operations checklist

* Terminate TLS at the gateway (or a reverse proxy) and at PocketBase.
* Rate-limit `/api/authorize` at the edge (PocketBase also rate-limits auth).
* Monitor `/healthz` (liveness) and `/readyz` (PocketBase reachability).
* Back up PocketBase `pb_data/` and test restores. The server cannot recover plaintext
  for a user who loses their master password — by design.
* Rotate `GATEWAY_JWT_SECRET` by deploying a new value; existing gateway tokens expire
  within `GATEWAY_TOKEN_TTL` (≤1 h).
* Rotate the PocketBase superuser password and update `PB_ADMIN_PASSWORD`.
* Pin the PocketBase image tag and the gateway image digest in production.
* Keep `MAX_BLOB_BYTES` modest; sync payloads are session/bookmark-sized, not media.

## Threat model / non-goals

* The server sees metadata (user id, device id/name, kind, sizes, timestamps), never
  browsing plaintext.
* Account compromise exposes ciphertext only; the attacker still needs the master
  password.
* Lost master password = unrecoverable sync data. There is no server-side escrow.
* The gateway does **not** implement sign-up, password reset, email verification, or
  billing. Use PocketBase's auth collection and your identity provider.
* The `passwords` kind is end-to-end encrypted like everything else, but treat it as a
  convenience store, not a hardened password manager, unless you add platform biometrics
  and a dedicated audit.

## Verification

The gateway was compiled and exercised in the authoring environment with a throwaway
Rust 1.100 GNU toolchain, against both a mock PocketBase and a real **PocketBase v0.40.6**
instance:

* `cargo check --all-targets`
* `cargo fmt --check`
* `cargo clippy --all-targets -- -D warnings`
* `cargo build --release --locked`
* Mock runtime smoke test: `/healthz`, `/readyz`, `/api/authorize`, sync
  upsert/read/update/delete, device registration/deletion, invalid-blob rejection,
  invalid-JWT rejection, and CORS preflight.
* Real-PocketBase integration: schema import + repeat import, superuser auth, user
  `auth-refresh`, sync upsert (unique index), a 12-way concurrent upsert resolving to one
  row, JSON/number/date fields, user-scoped reads, direct client writes denied, cross-user
  isolation, public `filter_meta` read with admin-only writes, and the same validation/CORS
  checks.

`Cargo.lock` is committed and the Dockerfile builds with `--locked`. Re-run the checks on
your target platform/CI before shipping:

```bash
cd private-server/gateway
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo build --release --locked
```

The frontend (`cd public-core && npm run build`) is already verified. See `../BUILD.md`
for end-to-end packaging commands.
