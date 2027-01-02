#!/bin/sh
# Build Orbit.app (ad-hoc signed): web app, sidecar bundle, Node runtime, Tauri shell.
# usage: sh scripts/build-app.sh                  (debug build)
#        ORBIT_RELEASE=1 sh scripts/build-app.sh  (release build: smaller and faster, for a download)
# Also builds the Swift key helper (mac-helpers/orbit-keys, release, arm64) and puts it in Contents/MacOS.
# env:   ORBIT_NODE_BIN   Node 22 binary to bundle (default: `node` on PATH). It must link system libraries only.
#        ORBIT_RELEASE    1 for the release build (the app is in core/target/release/bundle/macos/Orbit.app)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# Even builds with separate Cargo targets replace the same web, sidecar and
# Tauri staging directories. Keep the lock until this shell exits.
mkdir -p .orbit-build-cache
exec 9>>.orbit-build-cache/app.lock
if ! /usr/bin/lockf -s -t 0 9; then
  echo "Waiting for the other Orbit build in this checkout to finish…" >&2
  /usr/bin/lockf 9
fi
RES=desktop/src-tauri/resources
SWIFT_REMAP=""
if [ "${ORBIT_RELEASE:-0}" = "1" ]; then
  PROFILE=release; TAURI_FLAGS=""
  # Keep the build machine's home folder out of the programs. Compilers write source paths into them (panic messages, debug
  # information), and they would show the account name of the person who built the app. The more specific mapping comes last.
  export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home/build --remap-path-prefix=$ROOT=/orbit"
  # strip_release below uses the platform strip tool. Avoid a second Rust
  # strip pass and Swift debug maps that point at remapped build paths.
  export CARGO_PROFILE_RELEASE_STRIP=none
  SWIFT_REMAP="-debug-info-format none -Xswiftc -file-prefix-map -Xswiftc $ROOT=/orbit"
else
  PROFILE=debug; TAURI_FLAGS="--debug"
fi
TARGET=${CARGO_TARGET_DIR:-"$ROOT/core/target"}
case "$TARGET" in /*) ;; *) TARGET="$ROOT/$TARGET" ;; esac
export CARGO_TARGET_DIR="$TARGET"
APP="$TARGET/$PROFILE/bundle/macos/Orbit.app"
KEYS=mac-helpers/orbit-keys
SCREEN=mac-helpers/orbit-screen
# Stable designated requirements: macOS ties Input Monitoring and Accessibility grants to the code identity.
# An ad-hoc signature alone is a hash of the code, so a grant would reset on every build. See desktop/README.md.
REQ_APP='designated => identifier "dev.orbit.app"'
REQ_KEYS='designated => identifier "dev.orbit.app.keys"'
REQ_SCREEN='designated => identifier "dev.orbit.app.screen"'

# Rust: use the toolchain on PATH, else the pinned one from rustup's folder (never runs rustup).
if ! command -v cargo >/dev/null 2>&1; then
  for d in "$HOME"/.rustup/toolchains/1.99.1-*/bin; do [ -x "$d/cargo" ] && PATH="$d:$PATH"; done
fi
command -v cargo >/dev/null 2>&1 || { echo "build-app: cargo not found"; exit 1; }

echo "== 1/7 web app and sidecar bundle"
if [ "${ORBIT_SKIP_INSTALL:-0}" != 1 ]; then
  pnpm install --frozen-lockfile --ignore-scripts
  pnpm --dir web install --frozen-lockfile --ignore-scripts
fi
export VITE_ORBIT_BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export VITE_ORBIT_REVISION="$(git describe --always --dirty 2>/dev/null || echo unknown)"
if [ "${ORBIT_RELEASE:-0}" = 1 ]; then
  SOURCE_ID=$(python3 scripts/orbit-release.py source)
  export VITE_ORBIT_REVISION="$VITE_ORBIT_REVISION · $(echo "$SOURCE_ID" | cut -c1-12)"
fi
if [ "${ORBIT_BUNDLER:-pnpm}" = bun ]; then
  APP_VERSION=$(node -p "require('./desktop/src-tauri/tauri.conf.json').version") bun run --cwd web build
  bun run --cwd sidecar build:bundle
else
  APP_VERSION=$(node -p "require('./desktop/src-tauri/tauri.conf.json').version") pnpm --dir web run build
  pnpm --filter orbit run build:bundle
fi

echo "== 2/7 Node runtime"
NODE_SRC=${ORBIT_NODE_BIN:-$(command -v node)}
NODE_SRC=$(cd "$(dirname "$NODE_SRC")" && pwd -P)/$(basename "$NODE_SRC")
[ -f "$NODE_SRC" ] || { echo "build-app: no Node binary (set ORBIT_NODE_BIN)"; exit 1; }
"$NODE_SRC" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "build-app: Node 22 or newer needed"; exit 1; }
# A portable Node links system libraries only. A Homebrew Node links other dylibs and cannot be copied.
if otool -L "$NODE_SRC" | tail -n +2 | awk '{print $1}' | grep -v -e '^/usr/lib/' -e '^/System/Library/' >/dev/null; then
  echo "build-app: $NODE_SRC links libraries outside /usr/lib and /System:"
  otool -L "$NODE_SRC" | tail -n +2
  echo "Use an official Node tarball binary (nodejs.org), then set ORBIT_NODE_BIN."
  exit 1
fi
mkdir -p "$RES"
cp "$NODE_SRC" "$RES/node"
chmod 755 "$RES/node"

# The oldest macOS that Orbit supports. Every program in the app uses this value.
MIN_MACOS=$(node -p 'require("./desktop/src-tauri/tauri.conf.json").bundle.macOS.minimumSystemVersion')

echo "== 3/7 stage the sidecar"
rm -rf "$RES/sidecar"
node scripts/stage-sidecar.mjs "$ROOT/$RES/sidecar"
MONITOR=sidecar/dist/resource-monitor/darwin-arm64/orbit-resource-monitor
mkdir -p "$RES/$(dirname "$MONITOR")"
xcrun clang -arch arm64 -mmacosx-version-min="$MIN_MACOS" -O2 -fobjc-arc -Wall -Wextra -Werror -framework Foundation \
  mac-helpers/orbit-resource-monitor/main.m -o "$RES/$MONITOR"
chmod 755 "$RES/$MONITOR"

echo "== 4/7 native helpers (Swift, release, arm64)"
command -v swift >/dev/null 2>&1 || { echo "build-app: swift not found (install the Xcode command line tools)"; exit 1; }
# Keep Swift intermediates with the selected Cargo target so an external
# build volume also takes the helper caches. Use the same path for discovery.
build_swift_helper() {
  package=$1
  shift
  swift build -c release --arch arm64 --package-path "$package" \
    --scratch-path "$TARGET/swift-${package##*/}" "$@"
}
if [ -n "${ORBIT_HELPER_BUNDLE:-}" ]; then
  codesign --verify --strict --deep -R='identifier "dev.orbit.app"' "$ORBIT_HELPER_BUNDLE"
  test -z "$(git status --porcelain -- "$KEYS" "$SCREEN")"
  KEYS_BIN="$ORBIT_HELPER_BUNDLE/Contents/MacOS/orbit-keys"
  SCREEN_BIN="$ORBIT_HELPER_BUNDLE/Contents/MacOS/orbit-screen"
  test -z "$(find "$KEYS/Sources" "$KEYS/Package.swift" -newer "$KEYS_BIN" -print -quit)"
  test -z "$(find "$SCREEN/Sources" "$SCREEN/Package.swift" -newer "$SCREEN_BIN" -print -quit)"
else
  build_swift_helper "$KEYS" $SWIFT_REMAP
  KEYS_BIN=$(build_swift_helper "$KEYS" --show-bin-path)/orbit-keys
  build_swift_helper "$SCREEN" $SWIFT_REMAP
  SCREEN_BIN=$(build_swift_helper "$SCREEN" --show-bin-path)/orbit-screen
fi
if [ "${ORBIT_SKIP_TESTS:-0}" != 1 ]; then
  "$KEYS_BIN" --selftest >/dev/null
  "$SCREEN_BIN" --selftest
fi

echo "== 5/7 Tauri build ($PROFILE)"
[ -x desktop/node_modules/.bin/tauri ] || (cd desktop && pnpm install --ignore-workspace --frozen-lockfile)
# shellcheck disable=SC2086 -- TAURI_FLAGS is empty or one flag.
(cd desktop && node_modules/.bin/tauri build $TAURI_FLAGS --bundles app \
  --config '{"bundle":{"resources":{"resources/node":"node","resources/sidecar":"sidecar"}}}')
[ -d "$APP" ] || { echo "build-app: $APP was not made"; exit 1; }

echo "== 6/7 ad-hoc signature"
if [ "${ORBIT_RELEASE:-0}" = 1 ]; then
  python3 scripts/orbit-release.py stamp "$APP" "$SOURCE_ID"
fi
# Sign every Mach-O file we ship, then the bundle.
find "$APP/Contents/Resources" -type f \( -name node -o -name '*.node' -o -name '*.dylib' \) | while read -r f; do
  codesign --force -s - "$f" >/dev/null 2>&1 || true
done
# The helper sits next to the main binary, so TCC and launchd see it as part of the app.
# A release build drops the debug symbols. They list the object files of the build machine, with its home folder.
strip_release() { if [ "${ORBIT_RELEASE:-0}" = "1" ]; then strip -S "$1"; fi; }
cp "$KEYS_BIN" "$APP/Contents/MacOS/orbit-keys"
chmod 755 "$APP/Contents/MacOS/orbit-keys"
strip_release "$APP/Contents/MacOS/orbit-keys"
codesign --force -s - -i dev.orbit.app.keys -r="$REQ_KEYS" "$APP/Contents/MacOS/orbit-keys"
cp "$SCREEN_BIN" "$APP/Contents/MacOS/orbit-screen"
chmod 755 "$APP/Contents/MacOS/orbit-screen"
strip_release "$APP/Contents/MacOS/orbit-screen"
codesign --force -s - -i dev.orbit.app.screen -r="$REQ_SCREEN" "$APP/Contents/MacOS/orbit-screen"
xcrun swiftc -O -target "arm64-apple-macos$MIN_MACOS" -file-prefix-map "$ROOT=/orbit" -module-cache-path "${CLANG_MODULE_CACHE_PATH:-${TMPDIR:-/tmp}/orbit-swift-modules}" \
  "$ROOT/mac-helpers/orbit-resources/main.swift" "$ROOT/mac-helpers/orbit-resources/MacStep.swift" -o "$APP/Contents/MacOS/orbit-resources"
strip_release "$APP/Contents/MacOS/orbit-resources"
codesign --force -s - -i dev.orbit.app.resources "$APP/Contents/MacOS/orbit-resources"
strip_release "$APP/Contents/MacOS/orbit"
MONITOR_BIN="$APP/Contents/Resources/$MONITOR"
codesign --force -s - -i dev.orbit.app.resource-monitor "$MONITOR_BIN"
# No --deep here: it would sign the helper again with the app requirement. Every nested file is signed above.
codesign --force -s - -r="$REQ_APP" "$APP"

echo "== 7/7 verify"
# A program built without a target needs the macOS of the build machine, so it fails on an older Mac.
for f in "$APP"/Contents/MacOS/* "$MONITOR_BIN" "$APP/Contents/Resources/node"; do
  needs=$(otool -l "$f" | awk '$1 == "minos" { print $2; exit }')
  [ "$(printf '%s\n%s\n' "$needs" "$MIN_MACOS" | sort -V | tail -1)" = "$MIN_MACOS" ] \
    || { echo "build-app: $f needs macOS $needs, but Orbit supports macOS $MIN_MACOS"; exit 1; }
done
codesign --verify --strict --verbose=2 "$MONITOR_BIN"
if [ "${ORBIT_SKIP_TESTS:-0}" != 1 ]; then node scripts/check-mac-monitor.mjs "$MONITOR_BIN"; fi
node scripts/mac-notices.mjs "$APP/Contents/Resources/sidecar/dist/client/third-party-licenses.json" --verify
codesign --verify --deep --strict --verbose=2 "$APP"
codesign --verify --strict --verbose=2 "$APP/Contents/MacOS/orbit-keys"
codesign --verify --strict --verbose=2 "$APP/Contents/MacOS/orbit-screen"
if [ "${ORBIT_SKIP_TESTS:-0}" != 1 ]; then
  "$APP/Contents/MacOS/orbit-keys" --selftest
  "$APP/Contents/MacOS/orbit-screen" --selftest
fi
if [ "${ORBIT_RELEASE:-0}" = "1" ]; then
  # A download must not carry the account name or home folder of the person who built it.
  if grep -rlaF "$HOME" "$APP" >/dev/null 2>&1; then
    echo "build-app: the release app still holds the build machine's home folder in:"
    grep -rlaF "$HOME" "$APP"
    exit 1
  fi
  echo "no home folder path inside the app"
  python3 scripts/orbit-release.py verify "$APP"
fi
du -sh "$APP"
echo "built $APP"
