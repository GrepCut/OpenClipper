# Models Automation

Independent, verified Open Clipper model set for manual publication to
Cloudflare R2 at `https://models.openclipper.grepcut.com/v1`.

Automation publishes production ASR files: Parakeet and Whisper Large v3
Turbo DirectML. Test WAVs, README, and native
`src-tauri/resources/models/clipper-vision` are not uploaded to the CDN.

```powershell
npm run models:prepare
npm run models:verify
npm run models:promote
```

Upload the contents of `models_automation/r2_mirror/` to the bucket, preserving
the `v1/` prefix. Publish `v1/models/...` files first, then
`v1/model-manifest.json`; after each change, invalidate the manifest cache.

Local development always uses `public/models`. Production web fetches
models directly from the CDN, and production Tauri uses a local,
verified cache.

## macOS overlay (`v1/models/macos/`)

Core ML packages that only macOS uses live in `public/models/macos/<model>/`,
mirroring `v1/models/macos/<model>/` (see `public/models/macos/README.md`).
They can only be generated on a Mac, where the Windows-side ASR sources are
usually absent, so they publish on their own:

```sh
python3 scripts/models/fetch-coreml-asr.py   # Parakeet + Whisper (native Core ML)
npm run models:prepare:macos
```

This merges their entries into `model-manifest.json` (all other entries stay
as published) and writes the upload set to `models_automation/r2_mirror_macos/v1/`.
Upload `v1/models/macos/` first, then `v1/model-manifest.json`, without
deleting anything else in the bucket. A later full `prepare` on Windows keeps
the published macOS entries when their sources are not present.

## WinML bundle (`clipper-vision`)

Tauri WinML loads vision models from `src-tauri/resources/models/clipper-vision/`, bundled
at build time:

```powershell
npm run tauri:build:fast
```
