#!/usr/bin/env bash
# Builds (optionally), runs the macOS app and writes plain text logs in the repo root:
#   mac-debug-build.txt    output of the build (only with "build")
#   mac-debug-run.txt      full stderr of the app
#   mac-debug-summary.txt  which stages ran on GPU/Neural Engine and which on CPU
# Files are overwritten on every run.
#   npm run mac:debug            run the existing build
#   npm run mac:debug:build      rebuild first, then run
# Optional env: OPEN_CLIPPER_COREML=cpu|gpu, OPEN_CLIPPER_COREML_PROFILE=1,
#               OPEN_CLIPPER_VIDEOTOOLBOX=0 (compare against software decode)
set -uo pipefail
cd "$(dirname "$0")/.."

BUILD_LOG=mac-debug-build.txt
RUN_LOG=mac-debug-run.txt
SUMMARY=mac-debug-summary.txt

if [ "${1:-}" = "build" ]; then
  echo "Building. Output is also written to $BUILD_LOG"
  npm run tauri:build 2>&1 | tee "$BUILD_LOG"
  if [ "${PIPESTATUS[0]}" -ne 0 ]; then
    echo "Build failed. See $BUILD_LOG" >&2
    exit 1
  fi
fi

APP="src-tauri/target/release/bundle/macos/Open Clipper.app/Contents/MacOS/open-clipper"
if [ ! -x "$APP" ]; then
  echo "Missing $APP. Run: npm run mac:debug:build" >&2
  exit 1
fi

echo "Logging to $RUN_LOG. Use the app, then quit it (Cmd+Q) to get $SUMMARY."
echo "Env: OPEN_CLIPPER_COREML=${OPEN_CLIPPER_COREML:-default} OPEN_CLIPPER_VIDEOTOOLBOX=${OPEN_CLIPPER_VIDEOTOOLBOX:-default}"

"$APP" 2>&1 | tee "$RUN_LOG" | grep --line-buffered -i -E 'whisper|parakeet|vocals|coreml|core ml|videotoolbox|\[analysis|vision|face model|ort |onnx|perf render|perf disk write|error|panic'

node scripts/mac-log-summary.mjs "$RUN_LOG" | tee "$SUMMARY"
echo "Wrote $BUILD_LOG (if built), $RUN_LOG and $SUMMARY"
