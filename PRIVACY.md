# Hebrow Privacy Policy

Hebrow is a privacy-first browser. This document explains what data the browser
stores, what optional cloud features transmit, and what Hebrow does **not** do.

## Local data by default

Browsing history, bookmarks, downloads, session state, settings, and local
screenshots are stored on your device by default. They are never uploaded unless
you explicitly turn on cloud sync and press **Sync Now**.

The local SQLite database and session encryption key live inside Hebrow's
application data directory. Uninstalling the app may remove them depending on
your platform; export anything you want to keep first.

## Optional end-to-end encrypted cloud sync

Cloud sync is opt-in. When you create an account and use **Settings → Cloud
Sync**:

- Your account is authenticated through PocketBase over HTTPS.
- Your settings and bookmarks are encrypted **on your device** before upload
  using AES-256-GCM with a key derived from your sync passphrase via Argon2id.
- The gateway receives only ciphertext, device metadata (device id/name,
  platform, app version), payload kind, timestamps, and ciphertext sizes.
- Hebrow's servers cannot read your browsing data, bookmarks, or settings.
- Your passphrase is never sent to the server and is not stored in the cloud.
  If you lose it, encrypted cloud data cannot be recovered.

You can stop using cloud sync at any time by signing out. Locally stored data
remains on your device.

## What Hebrow does not do

- Hebrow does **not** sell user data to third parties.
- Hebrow does **not** inject advertising or sell browsing profiles.
- Hebrow does **not** upload browsing history or bookmarks unless you explicitly
  enable sync and trigger it.
- Hebrow does **not** receive your sync passphrase or plaintext sync payloads.

## Third-party services

The optional cloud features use the following public endpoints:

- PocketBase (account authentication and encrypted collection storage):
  <https://cyan-bustard.pikapod.net>
- Hebrow gateway (short-lived sync tokens and encrypted relay):
  <https://hebrow-gateway.onrender.com>

These services process account identifiers, authentication metadata, device
metadata, timestamps, and encrypted payloads as described above. They do not
receive plaintext browsing data.

## Contact

Questions about privacy can be sent to <rzarzayevv0@gmail.com>.
