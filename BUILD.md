# Build & deploy

Exact commands for every Hebrow artifact. Run app commands from `public-core/`; run
server commands from `private-server/`.

## 0. Prerequisites

| Target | Requirements |
| --- | --- |
| All app builds | Node.js 20+ (tested with 26.13), npm 10+, Rust stable 1.89+ |
| Windows | Visual Studio 2022 Build Tools (**Desktop development with C++**), WebView2 (preinstalled on Win 11) |
| Linux | `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `patchelf`, `build-essential`, `curl`, `wget`, `file` |
| Android | JDK 17, Android SDK + NDK (26+), Rust Android targets |
| Server | Rust 1.89+ (gateway pins 1.100) or Docker + Docker Compose v2 |

Check the Tauri environment:

```bash
cd public-core
npm run tauri info
```

## 1. Verify the frontend (all platforms)

```bash
cd public-core
npm ci
npm run build          # tsc --noEmit && vite build
```

Expected: TypeScript clean, Vite writes `dist/`. The build is ~71 KB JS / 21 KB gzip.

## 2. Windows `.exe` / `.msi`

```powershell
cd public-core
rustup default stable-msvc
rustup target add x86_64-pc-windows-msvc
npm ci
npm run tauri build
```

Artifacts:

| Artifact | Path |
| --- | --- |
| Portable binary | `src-tauri\target\release\hebrow.exe` |
| NSIS installer | `src-tauri\target\release\bundle\nsis\Hebrow_1.0.0_x64-setup.exe` |
| MSI installer | `src-tauri\target\release\bundle\msi\Hebrow_1.0.0_x64_en-US.msi` |

Only one installer format:

```powershell
npm run tauri build -- --bundles nsis
npm run tauri build -- --bundles msi
```

Binary only (no installer):

```powershell
npm run tauri build -- --no-bundle
# or:
cargo build --release --manifest-path src-tauri\Cargo.toml
```

> The icon files in `src-tauri/icons/` are placeholders. Generate production icons
> **before** the release build:
>
> ```powershell
> npm run tauri icon path\to\hebrow-icon-1024.png
> ```

## 3. Linux `.deb` / `.AppImage`

```bash
sudo apt update
sudo apt install -y \
  libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libxdo-dev patchelf build-essential curl wget file

# Rust, if not already installed
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"

cd public-core
npm ci
npm run tauri build -- --bundles deb,appimage
```

Artifacts:

| Artifact | Path |
| --- | --- |
| Debian package | `src-tauri/target/release/bundle/deb/Hebrow_1.0.0_amd64.deb` |
| AppImage | `src-tauri/target/release/bundle/appimage/Hebrow_1.0.0_amd64.AppImage` |
| Portable binary | `src-tauri/target/release/hebrow` |

Install/test:

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/Hebrow_1.0.0_amd64.deb
chmod +x src-tauri/target/release/bundle/appimage/Hebrow_1.0.0_amd64.AppImage
./src-tauri/target/release/bundle/appimage/Hebrow_1.0.0_amd64.AppImage
```

## 4. Android `.apk`

Install the Rust targets once:

```bash
rustup target add \
  aarch64-linux-android \
  armv7-linux-androideabi \
  x86_64-linux-android \
  i686-linux-android
```

Set the toolchain environment (adjust paths to your SDK):

```bash
# Linux/macOS
export JAVA_HOME="/path/to/jdk-17"
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/26.1.10909125"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
```

```powershell
# Windows PowerShell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\26.1.10909125"
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

Initialize the Android project once, then build:

```bash
cd public-core
npm ci
npm run tauri android init
npm run tauri android build -- --apk
```

Locate the APK:

```bash
# Linux/macOS
find src-tauri/gen/android/app/build/outputs -name '*.apk'

# Windows PowerShell
Get-ChildItem -Recurse src-tauri\gen\android\app\build\outputs -Filter *.apk
```

The universal release APK is typically:

```
src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

AAB for Google Play:

```bash
npm run tauri android build -- --aab
```

### Android signing

Create a keystore once:

```bash
keytool -genkeypair -v \
  -keystore hebrow-release.jks \
  -alias hebrow \
  -keyalg RSA -keysize 2048 -validity 10000
```

Configure signing in the generated Gradle project (`src-tauri/gen/android/`), either
through Android Studio (**Build → Generate Signed App Bundle / APK**) or by adding a
`keystore.properties` and a `signingConfig` to
`src-tauri/gen/android/app/build.gradle.kts`. Keep the keystore and passwords out of git.

## 5. Gateway (local binary)

```bash
cd private-server/gateway
cp ../.env.example .env          # Windows: Copy-Item ..\.env.example .env
# edit .env: POCKETBASE_URL, PB_ADMIN_EMAIL, PB_ADMIN_PASSWORD, GATEWAY_JWT_SECRET
cargo run --release --locked
```

Build only:

```bash
cargo build --release --locked
# Linux:   target/release/hebrow-gateway
# Windows: target\release\hebrow-gateway.exe
```

`Cargo.lock` is committed; keep `--locked` for reproducible builds.

Pre-flight checks:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --locked
cargo build --release --locked
```

Health:

```bash
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/readyz
```

## 6. PocketBase + gateway with Docker Compose

```bash
cd private-server
cp .env.example .env             # Windows: Copy-Item .env.example .env
docker compose up -d --build
```

Create the PocketBase superuser on first run:

```bash
docker compose exec pocketbase /pocketbase superuser create admin@example.com 'CHANGE_ME_STRONG'
# If the binary is on PATH:
# docker compose exec pocketbase pocketbase superuser create admin@example.com 'CHANGE_ME_STRONG'
```

Then:

1. Put the same credentials in `.env` (`PB_ADMIN_EMAIL`, `PB_ADMIN_PASSWORD`).
2. Set a real `GATEWAY_JWT_SECRET` (≥32 chars).
3. `docker compose up -d gateway`
4. Open `http://localhost:8090/_/` → **Settings → Import collections** → paste
   `private-server/pb_schema.json` → **Review → Import**.
5. Create a normal app user in the **users** collection.
6. Verify:

```bash
curl http://localhost:8080/healthz
curl http://localhost:8080/readyz
```

Stop / reset:

```bash
docker compose down              # keep data
docker compose down -v           # ⚠ also removes named volumes (pb_data is a bind mount)
```

## 7. Deploy the gateway to Koyeb

The repository must be on GitHub (public or connected private). The Dockerfile is
`private-server/gateway/Dockerfile`; use `private-server/gateway` as the build work
directory.

```bash
koyeb login

# Generate and store secrets server-side. Never put them in the repo.
koyeb secret create hebrow-jwt --value "$(openssl rand -hex 32)"
koyeb secret create hebrow-pb-password --value 'YOUR_POCKETBASE_SUPERUSER_PASSWORD'

koyeb app init hebrow-gateway \
  --git github.com/your-org/hebrow \
  --git-branch main \
  --git-builder docker \
  --git-workdir private-server/gateway \
  --git-docker-dockerfile Dockerfile \
  --instance-type nano \
  --regions fra \
  --port 8080:http \
  --route /:8080 \
  --checks 8080:http:/healthz \
  --env POCKETBASE_URL=https://your-pb.pikapods.com \
  --env PB_ADMIN_EMAIL=admin@example.com \
  --env 'PB_ADMIN_PASSWORD={{secret.hebrow-pb-password}}' \
  --env 'GATEWAY_JWT_SECRET={{secret.hebrow-jwt}}' \
  --env ALLOWED_ORIGINS=http://tauri.localhost,https://tauri.localhost,tauri://localhost
```

PowerShell equivalent for the JWT secret:

```powershell
$jwt = -join ((1..64) | ForEach-Object { '{0:x}' -f (Get-Random -Max 16) })
koyeb secret create hebrow-jwt --value $jwt
```

After the first deploy, note the public HTTPS URL (e.g.
`https://hebrow-gateway-xxxx.koyeb.app`) and set it as `GATEWAY_URL` in the client
configuration. Point `POCKETBASE_URL` at the PikaPods PocketBase host.

If your CLI version lacks `--git-workdir`, set it in the Koyeb dashboard: **Builder =
Docker**, **Work directory = `private-server/gateway`**, **Dockerfile = `Dockerfile`**,
**Port = 8080**, **Health check = `/healthz`**.

## 8. PocketBase on PikaPods

1. Create a **PocketBase** pod, choose a region close to the gateway, attach a persistent
   volume.
2. Note the public HTTPS URL and the admin credentials.
3. Open `https://<pod-host>/_/` → **Settings → Import collections** → import
   `pb_schema.json`.
4. Create app users (or enable sign-up + email verification in the **users** collection).
5. Set the gateway's `POCKETBASE_URL=https://<pod-host>`, `PB_ADMIN_EMAIL`, and
   `PB_ADMIN_PASSWORD`.
6. Enable PikaPods backups and test a restore.

## 9. Shuttle

Shuttle’s current platform expects a Rust entry point annotated with
`#[shuttle_runtime::main]` and secrets supplied through `SecretStore`; it does not run
arbitrary Dockerfiles. The gateway is a standard Axum binary, so use the Dockerfile with
Koyeb/Fly/Render/any VPS. To target Shuttle, wrap `build_router(state)` in a Shuttle
entry point and map `SecretStore` values to `POCKETBASE_URL`, `PB_ADMIN_EMAIL`,
`PB_ADMIN_PASSWORD`, and `GATEWAY_JWT_SECRET`. Do not commit `Secrets.toml`.

## 10. Release checklist

- [ ] Replace placeholder icons: `npm run tauri icon path\to\icon.png`.
- [ ] Bump the version in `public-core/package.json`, `public-core/src-tauri/Cargo.toml`,
      `public-core/src-tauri/tauri.conf.json`, and `private-server/gateway/Cargo.toml`.
- [ ] `cd public-core && npm ci && npm run build`.
- [ ] `cd public-core && npm run tauri build` (Windows), `--bundles deb,appimage`
      (Linux), `npm run tauri android build -- --apk` (Android).
- [ ] `cd private-server/gateway && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo build --release --locked`.
- [ ] Import `pb_schema.json` into the production PocketBase and create an app user.
- [ ] Set strong `GATEWAY_JWT_SECRET`, `PB_ADMIN_PASSWORD`, and HTTPS on both services.
- [ ] Test the full flow: PB login → `/api/authorize` → encrypt → `PUT /api/sync` →
      `GET /api/sync/{device}` → decrypt on a second device.
- [ ] Verify `/healthz` and `/readyz`; configure uptime alerts.
- [ ] Back up PocketBase `pb_data/` and test restore.
- [ ] Run the secret scan (`gitleaks detect --config .gitleaks.toml`) and ensure no
      `.env`, keystore, or token is committed.
