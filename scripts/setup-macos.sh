#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)-$(uname -m)" != Darwin-arm64 ]]; then
  echo "Run setup from a native Apple Silicon shell." >&2
  exit 1
fi
if ! xcrun --find clang >/dev/null 2>&1; then
  echo "Install Xcode Command Line Tools with xcode-select --install." >&2
  exit 1
fi
if ! command -v cargo >/dev/null && [[ -f "${CARGO_HOME:-$HOME/.cargo}/env" ]]; then
  source "${CARGO_HOME:-$HOME/.cargo}/env"
fi
if ! command -v cargo >/dev/null; then
  echo "Install Rust with rustup (https://rustup.rs/), then run setup again." >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
destination="$root/third_party/macos-arm64"
recipe="$(shasum -a 256 "$0" | cut -d ' ' -f 1)"
if [[ -f "$destination/ready" && "$(cat "$destination/ready")" == "$recipe" ]]; then
  echo "Apple Silicon libraries are ready."
  exit 0
fi
mkdir -p "$root/third_party"
work="$(mktemp -d "$root/third_party/.macos-build.XXXXXX")"
trap 'rm -rf "$work"' EXIT

fetch() {
  curl --fail --silent --show-error --location --retry 3 "$1" -o "$2"
  echo "$3  $2" | shasum -a 256 -c -
}

ffmpeg=ffmpeg-8.1.3
sherpa=sherpa-onnx-v1.13.4-osx-arm64-shared-lib
fetch "https://ffmpeg.org/releases/$ffmpeg.tar.xz" "$work/ffmpeg.tar.xz" \
  7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3
fetch "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.4/$sherpa.tar.bz2" "$work/sherpa.tar.bz2" \
  995d38d323eef0bfbfe7432dcceffda91bbd95525a15fa64fed517ed368378b9

tar -xf "$work/ffmpeg.tar.xz" -C "$work"
tar -xf "$work/sherpa.tar.bz2" -C "$work"
mkdir -p "$work/output"
export MACOSX_DEPLOYMENT_TARGET=15.5
(
  cd "$work/$ffmpeg"
  ./configure --prefix="$work/output/ffmpeg" --enable-shared --disable-static \
    --install-name-dir=@rpath --disable-autodetect --enable-videotoolbox \
    --enable-audiotoolbox --enable-zlib --enable-bzlib --disable-ffplay \
    --disable-doc >"$work/configure.log" 2>&1 || { cat "$work/configure.log"; exit 1; }
  make -j"$(sysctl -n hw.logicalcpu)" >"$work/make.log" 2>&1 || { tail -100 "$work/make.log"; exit 1; }
  make install >"$work/install.log" 2>&1 || { tail -100 "$work/install.log"; exit 1; }
)

for binary in ffmpeg ffprobe; do
  tool="$work/output/ffmpeg/bin/$binary"
  install_name_tool -add_rpath @loader_path/../lib "$tool"
  codesign --force --sign - "$tool"
done
cp "$work/$ffmpeg/COPYING.LGPLv2.1" "$work/output/FFmpeg-LICENSE.txt"

mv "$work/$sherpa" "$work/output/sherpa"
mkdir "$work/output/runtime"
# Stage by Mach-O install name. The unversioned names remain available for linking.
for library in "$work/output/ffmpeg/lib/"*.dylib "$work/output/sherpa/lib/"*.dylib; do
  name="$(otool -D "$library" | tail -n 1)"
  name="${name##*/}"
  target="$work/output/runtime/$name"
  if [[ ! -f "$target" ]]; then
    cp -L "$library" "$target"
    chmod u+w "$target"
    install_name_tool -id "@rpath/$name" "$target"
    while IFS= read -r dependency; do
      case "$dependency" in
        /usr/lib/*|/System/Library/*|@rpath/*|@loader_path/*) ;;
        *) install_name_tool -change "$dependency" "@rpath/${dependency##*/}" "$target" ;;
      esac
    done < <(otool -L "$target" | awk 'NR > 2 {print $1}')
    codesign --force --sign - "$target"
  fi
done
# Upstream's libraries keep a signature that install_name_tool or extraction invalidates.
# Apple Silicon kills a process that loads one, and cargo copies these into target/.
for library in "$work/output/sherpa/lib/"*.dylib; do
  codesign --force --sign - "$library"
done
printf '%s\n' "$recipe" >"$work/output/ready"
rm -rf "$destination"
mv "$work/output" "$destination"
echo "Apple Silicon libraries are ready."
