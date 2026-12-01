# Release signing

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/).

## Windows — SignPath Foundation

Windows `.exe` and `.msi` artifacts are submitted to SignPath when the repository
has the SignPath credentials. Until the SignPath Foundation project is approved,
the SignPath step is skipped and the workflow still publishes unsigned Windows
artifacts.

Add these repository secrets after the SignPath project is approved:

| Secret | Purpose |
| --- | --- |
| `SIGNPATH_API_TOKEN` | SignPath REST API token |
| `SIGNPATH_ORGANIZATION_ID` | SignPath organization ID |
| `SIGNPATH_PROJECT_SLUG` | SignPath project slug |
| `SIGNPATH_SIGNING_POLICY_SLUG` | Signing policy slug configured in SignPath |

Set them with:

```bash
gh secret set SIGNPATH_API_TOKEN --repo ItzRza/Hebrow
gh secret set SIGNPATH_ORGANIZATION_ID --repo ItzRza/Hebrow
gh secret set SIGNPATH_PROJECT_SLUG --repo ItzRza/Hebrow
gh secret set SIGNPATH_SIGNING_POLICY_SLUG --repo ItzRza/Hebrow
```

The workflow exposes `SIGNPATH_API_TOKEN` as an environment variable and checks
`env.SIGNPATH_API_TOKEN` in the step condition. GitHub does not permit the
`secrets` context directly in `if:` expressions.

## Android — release keystore

The release APK is signed with the repository's release keystore on every build.
The keystore is generated locally as `hebrow-release.jks` and is ignored by Git.
The following repository secrets are configured:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

The CI job decodes the keystore into the runner's temporary directory, builds the
release APK, signs it with `apksigner`, verifies it, and uploads the signed APK.

## Linux — GPG and checksums

The release key identity is:

```text
Hebrow Release Signing <rzarzayevv0@gmail.com>
```

Public key: [`../public-signing-key.asc`](../public-signing-key.asc)  
Fingerprint: `7A5E83CB4A146ACF3CC5EBD6408F373BAA0AC11F`

The following repository secrets are configured:

- `LINUX_GPG_PRIVATE_KEY` — armored private key
- `LINUX_GPG_PASSPHRASE` — key passphrase

For each release the Linux job:

1. Imports the public key and the private key into a temporary `GNUPGHOME`.
2. Creates detached armored signatures for every `.deb` and `.AppImage`.
3. Generates `SHA256SUMS.txt` containing both artifacts.
4. Signs `SHA256SUMS.txt` with a detached `.asc` signature.
5. Uploads the signatures and checksums with the release artifacts.

Verify a download with:

```bash
gpg --import public-signing-key.asc
gpg --verify Hebrow_1.0.0_amd64.AppImage.asc Hebrow_1.0.0_amd64.AppImage
sha256sum -c SHA256SUMS.txt
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
```

## Release notes attribution

Every GitHub Release body includes:

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
