# Releasing

d2s-helper updates from GitHub Releases. The installed app checks
`release.baseUrl` in `electrobun.config.ts`, which points at:

```text
https://github.com/smurfiez/d2s-helper/releases/latest/download
```

GitHub's `/releases/latest` redirect excludes prereleases, so only stable
releases reach installed apps. The Updater derives the per-platform filenames
from that base (`stable-macos-arm64-update.json`, `stable-win-x64-update.json`,
and so on).

## 1. Bump the version

Edit `app.version` in `electrobun.config.ts` (for example `0.1.0` → `0.2.0`)
and commit it. Keep it aligned with the release tag; the version is baked into
`version.json` and shown in the tray and the updater metadata.

## 2. Build each platform

Run on each target machine, from a clean checkout of the same commit:

```sh
hutch run build
```

- macOS: build on Apple Silicon or Intel as appropriate.
- Windows: build on Windows.

Each build writes to `artifacts/`: the platform installer, the compressed full
bundle, the checksum sidecar, the `*-update.json` manifest, and (when a previous
release is reachable) delta patches. Do not rename these files.

## 3. Tag the release

```sh
git tag d2s-helper/v0.2.0
git push origin d2s-helper/v0.2.0
```

The tag must match the version in `electrobun.config.ts`.

## 4. Upload the artifacts

Create the GitHub release for the tag, then upload **all** of each platform's
`artifacts/` files to it, flattening them into the release assets (GitHub
Release assets are a flat namespace, which is exactly what the Updater
expects):

1. Upload the full bundles, installers, checksum sidecars and patches first.
2. Upload each `*-update.json` manifest last, after everything it references is
   available.

The Updater requests `<channel>-<os>-<arch>-update.json` from
`releases/latest/download`; a manifest that arrives before its bundle would
point at a missing file.

## 5. Verify

Install the previous release, open the tray menu and choose
**Check for updates**, then apply the update and confirm the new version in the
tray. The update only applies while no game action is in flight; a quit or
apply request during an action is vetoed and retried when the watcher is idle.

## Notes

- Prereleases are invisible to installed apps. Use a static host with a stable
  base URL if canary builds need to update automatically.
- Keep old hash-named patch files on the release; the Updater follows the patch
  chain and falls back to the full bundle on a 404.
- Never rebuild a version just to regenerate metadata: rebuilds can change the
  build hash. If an upload is incomplete, upload the exact missing files.
