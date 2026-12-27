#!/bin/sh
# Build the test window app into a temporary folder. It never writes into the repo.
# usage: sh build.sh [OUT_DIR]     (default: a new folder under $TMPDIR)
# The bundle id is org.example.orbit.screenfixture. Computer control accepts only this id in stage 5.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-$(mktemp -d "${TMPDIR:-/tmp}/orbit-fixture.XXXXXX")}
APP="$OUT/OrbitTestWindow.app"
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>OrbitTestWindow</string>
  <key>CFBundleIdentifier</key><string>org.example.orbit.screenfixture</string>
  <key>CFBundleName</key><string>Orbit Test Window</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
swiftc -O "$HERE/main.swift" -o "$APP/Contents/MacOS/OrbitTestWindow"
codesign --force --sign - "$APP"
echo "$APP"
