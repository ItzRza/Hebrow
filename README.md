# Hebrow

[![Build](https://github.com/ItzRza/Hebrow/actions/workflows/build.yml/badge.svg)](https://github.com/ItzRza/Hebrow/actions/workflows/build.yml)

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

**Hebrow** (`com.hebrow.browser`) — an ultra-lightweight, privacy-first web browser built with
**100% Rust + Tauri v2 + PocketBase**. Native multi-webview tabs (no `<iframe>`), aggressive RAM
saver, built-in adblock & tracker shield, client-side E2EE sync, and a Rust Axum security gateway.

- **Idle RAM target:** < 160 MB (vs. Chrome/Brave/Firefox)
- **Renders 100% of modern sites** — native webviews, no `X-Frame-Options` restrictions
- **Platforms:** Windows (`.exe`/`.msi` · WebView2), Linux (`.deb`/`.AppImage` · WebKitGTK), Android (`.apk`)

## Monorepo layout

```
hebrow/
├── public-core/        # Open-source Hebrow UI + Tauri wrapper (the browser app)
│   ├── src/            # TypeScript/Tailwind shell UI
│   └── src-tauri/      # Rust core: webviews, adblock, E2EE, SQLite store, hardening
├── private-server/     # PRIVATE — PocketBase schema + Rust Axum security gateway
│   ├── pb_schema.json  # sync_blobs / devices / filter_meta collections + rules
│   ├── gateway/        # hebrow-gateway (Axum, Docker)
│   └── docker-compose.yml
└── BUILD.md            # exact Windows / Linux / Android / server build commands
```

> **Security:** the browser client holds **zero** admin keys or `.env` secrets. It authenticates
> via PocketBase Auth and talks to the Rust Axum gateway using short-lived JWTs. Browsing data is
> AES-256-GCM encrypted client-side (Argon2id key derivation) before sync. The gateway stores
> opaque ciphertext only.

## Status

- **PART 1 — Rust core:** multi-webview tabs, RAM saver, adblock engine, screenshot/clipboard,
  Argon2id + AES-256-GCM E2EE, autostart, anti-debug/anti-tamper, SQLite history/bookmarks/downloads.
- **PART 2 — Frontend:** full browser chrome (tabs, omnibox, find bar, downloads, history,
  bookmarks, settings, command palette, QR/share), 110 settings across 7 categories, 6 languages.
- **PART 3 — Private server:** PocketBase schema, PocketBase token broker, short-lived HS256
  gateway JWTs, encrypted sync relay, device registry, Dockerfile, Compose stack, Render/PikaPods
  deployment, and end-to-end build commands. The schema and gateway are tested against
  PocketBase v0.40.6.

## Download pre-built binaries

GitHub Actions builds every push to `main` and every `v*` tag:

- **Windows:** `.exe` (NSIS installer) and `.msi`
- **Linux:** `.deb` and `.AppImage`
- **Android:** `.apk`

Download the latest workflow artifacts from the
[**Build workflow**](https://github.com/ItzRza/Hebrow/actions/workflows/build.yml), or grab the
files attached to a [**GitHub Release**](https://github.com/ItzRza/Hebrow/releases) when a `v*`
tag is pushed.

By default, Android CI builds are signed with an ephemeral key so the APK installs directly.
For production signing (and update-compatible releases), configure the repository secrets
`ANDROID_KEY_BASE64`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`.

## Cloud sync

Cloud sync is preconfigured and ready on a fresh install:

- **PocketBase:** <https://cyan-bustard.pikapod.net>
- **Gateway:** <https://hebrow-gateway.onrender.com>

Open **Settings → Cloud Sync**, create an account or sign in, and press **Sync Now**.
Settings and bookmarks are encrypted locally with AES-256-GCM (Argon2id key derivation)
before upload; the endpoints above are public client configuration, not secrets.
Open registration is enabled, so new users do not need an administrator to create an account.

Source code and issues: <https://github.com/ItzRza/Hebrow>

## Build

See **[`BUILD.md`](BUILD.md)** for the exact commands:

```bash
cd public-core && npm ci && npm run build
npm run tauri build                       # Windows .exe/.msi, Linux .deb/.AppImage
npm run tauri android build -- --apk      # Android .apk
```

Private server:

```bash
cd private-server && cp .env.example .env
docker compose up -d --build
# then import pb_schema.json at http://localhost:8090/_/
```

Read [`private-server/README.md`](private-server/README.md) for the API contract, security model,
and deployment details.

## Privacy and licensing

See [`PRIVACY.md`](PRIVACY.md) for the local-data and optional E2EE sync policy.
Release-signing details are in [`docs/SIGNING.md`](docs/SIGNING.md).

## License

MIT. See [`LICENSE`](LICENSE).
