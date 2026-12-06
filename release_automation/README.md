# Release Automation

Local release mirror for Open Clipper desktop updater artifacts. This directory mirrors the layout that can later be uploaded to the `open-clipper-updates` Cloudflare R2 bucket at `https://updates.openclipper.grepcut.com`.

## Supported Flow

1. Prepare a desktop release version before build. This chooses the next `YY.M.BUILD` version and syncs all manifests:

   ```powershell
   npm run release:prepare
   ```

2. Build and verify the desktop artifacts:

   ```powershell
   npm run release:desktop
   ```

3. Promote the verified build into the local updater mirror:

   ```powershell
   npm run release:promote
   ```

4. Inspect local release state:

   ```powershell
   python release_automation\release_manager.py status
   ```

5. For a clean reinstall on Windows test machines, close the app and clear Open Clipper local state:

   ```powershell
   npm run release:clean-install -- -DryRun
   npm run release:clean-install
   ```

6. If promotion was wrong, roll back the last promoted release:

   ```powershell
   python release_automation\release_manager.py rollback
   ```

## Commands

- `prepare`: creates `prepared_release.json` and synchronizes all version manifests before build.
- `verify-build`: confirms manifest versions, installer names, and signatures match the prepared version.
- `verify-runtime`: checks values captured from `app.getVersion()` and `invoke("get_app_version")`.
- `promote`: copies the verified build into `r2_mirror` and updates `latest.json`.
- `rollback`: restores the previous active promoted version and re-syncs manifests locally.

## Output Layout

```text
release_automation/
  release_history.json
  r2_mirror/
    windows/x86_64/
      latest.json
      releases/
        26.8.1/
          Open Clipper_26.8.1_x64-setup.exe
          Open Clipper_26.8.1_x64-setup.exe.sig
          checksums.json
```

Upload the contents of `r2_mirror/` directly to the R2 bucket root (for example `windows/x86_64/latest.json`).

Default public base URL: `https://updates.openclipper.grepcut.com`

After upload, activate the release in the GrepCut admin panel under **Open Clipper Updates** with the platform URL and signature from `latest.json`.
## Microsoft Store MSIX

Use an x64 Windows build machine with a Windows SDK that includes `MakeAppx.exe`.
Build the current version with `npm run release:msix`. To prepare and build a new
Store release in one command, pass a higher app version:

```powershell
npm run release:msix -- --version 26.11.7
```

The command prints the path to `packaging/msix/out/OpenClipper_<version>.0_x64.msix`.
Upload it under **Packages** in the same Partner Center product for each release.
Microsoft Store signs and distributes the package. The Tauri updater is hidden and
disabled when Open Clipper runs with a Windows package identity. The NSIS release
uses the existing updater.

## Sentry source maps

Packaged builds upload hidden source maps to `01starling/javascript-react-d0` when
`SENTRY_AUTH_TOKEN` is set in the release environment. The token must allow release
artifact uploads. It is used only by the build plugin, never included in the app.
The plugin uses the same `open-clipper@<package version>` release as the runtime,
and removes `.map` files from `dist` after a successful upload.

For a deliberate standalone frontend upload, set `OPEN_CLIPPER_SENTRY_UPLOAD=1`
and run `npm run build:tauri`. That flag requires `SENTRY_AUTH_TOKEN`; upload
failures fail the build. Use a fresh release version for changed bundles.
Normal local builds and `--no-bundle` previews do not enable uploads automatically.

Regression checks for media fixes:

```powershell
npm test
npx tsc --noEmit
npm run lint
node scripts/smoke-render.mjs
```

The last check uses an isolated headless Edge profile and FFmpeg from PATH to
exercise real WebCodecs: 96 kHz audio, changing crops, stitched segments,
captions/branding and cancellation. It does not open user projects.
From `src-tauri`, run `cargo test --lib`, then explicitly run the native recovery
smoke with `cargo test --lib repairs_mpeg4_and_96khz_audio -- --ignored --nocapture`.

The publication round trip and packet-memory regression can be run together with
`cargo test --lib video::ffmpeg::compatible_media::tests -- --ignored --nocapture --test-threads=1`.
The memory check processes a temporary 30-second raw-video fixture (about 300 MiB)
and limits private-memory growth after warm-up to 64 MiB. The publication check
repairs the range, replaces `clip-trimmed.mp4`, reopens it, and verifies a Studio
cut uses H.264 while the original source stays intact.

Frontend preparation and restore tests use Vitest directly:
`npx vitest run src/features/clipper/lib/media/media-preflight.util.test.ts src/features/clipper/pipeline/stages/trim.util.test.ts`.


## macOS (Apple Silicon)

Use Python 3.12+, `minisign` (available via Homebrew), and the native setup in the project README. Configure the Tauri updater environment variables described above. For a notarized release, configure the Apple Developer ID Application signing identity in `APPLE_SIGNING_IDENTITY` or `APPLE_CERTIFICATE` and `APPLE_CERTIFICATE_PASSWORD`. For notarization use `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`, or `APPLE_API_KEY`, `APPLE_API_ISSUER`, and `APPLE_API_KEY_PATH`.

```sh
npm run release:desktop
npm run release:promote
```

The first command prepares the version and builds and verifies the notarized application and Tauri-signed `Open Clipper.app.tar.gz`. Promotion writes the per-platform manifest and archive under `r2_mirror/darwin/aarch64/`. Upload that directory to the existing R2 mirror and activate the version under **Open Clipper Updates** using the `darwin-aarch64` URL and signature from `latest.json`. If the version already exists for another platform, add the macOS asset to that release before activating it. The desktop app checks quietly at startup and installs after the user selects the existing update button in Settings.

The release manager selects the native platform by default. Use `python3 release_automation/release_manager.py --platform darwin-aarch64 status` to inspect the local macOS mirror. Deploy the platform activation migration with the backend before activating the first macOS release.


### macOS ad hoc releases

For a test release, use the Tauri updater keys from the regular release flow and opt into ad hoc application signing. The shell variable applies to building, verification, and promotion. On a Mac receiving the app for the first time, Gatekeeper may require approval under **System Settings → Privacy & Security → Open Anyway**. Distribute the resulting archive as a test release, for example on the `beta` channel if the build endpoint points to that channel.

```sh
(
  export OPEN_CLIPPER_MACOS_AD_HOC=1
  npm run release:desktop && npm run release:promote
)
```

Ad hoc promotion writes the Tauri-signed update archive, signature, and manifest under the same `darwin/aarch64/` mirror. Verification still checks the archive version, arm64 binaries, macOS code signature, and Tauri signature.
