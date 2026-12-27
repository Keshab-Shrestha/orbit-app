#!/bin/sh
# Run the built Orbit.app binary in headless smoke mode (no window), then check that no child process is left.
# usage: sh scripts/app-smoke.sh [path/to/Orbit.app]
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=${1:-$ROOT/core/target/debug/bundle/macos/Orbit.app}
BIN=$APP/Contents/MacOS/orbit
[ -x "$BIN" ] || { echo "app-smoke: no binary at $BIN (run scripts/build-app.sh)"; exit 1; }
/usr/libexec/PlistBuddy -c "Print :NSMicrophoneUsageDescription" "$APP/Contents/Info.plist" >/dev/null 2>&1 \
  || { echo "app-smoke: Info.plist has no NSMicrophoneUsageDescription (the microphone cannot work)"; exit 1; }
DATA=$(mktemp -d /private/tmp/orbit-app-smoke.XXXXXX)
# An owner may already be running Orbit. Only new matching PIDs can be leaks of this test.
pgrep -f "$APP|Resources/node|dist/bin.mjs|fake-orbit-keys|orbit-resource-monitor" >"$DATA/before-pids" || true

# The key helper: --selftest makes no event tap, posts no input and opens no window.
KEYS=$APP/Contents/MacOS/orbit-keys
if [ -x "$KEYS" ]; then
  "$KEYS" --selftest || { echo "app-smoke: orbit-keys --selftest FAILED"; exit 1; }
else
  echo "app-smoke: no helper at $KEYS (skipping its selftest)"
fi

# Stage 3 selftest initializes no AppKit UI, requests no permissions and reads no screen.
SCREEN=$APP/Contents/MacOS/orbit-screen
if [ -x "$SCREEN" ]; then
  "$SCREEN" --selftest || { echo "app-smoke: orbit-screen --selftest FAILED"; exit 1; }
fi

# A fake helper for the /__orbit/native check. The real helper never runs in the smoke test.
FAKE=$DATA/fake-orbit-keys
cat >"$FAKE" <<'FAKE_EOF'
#!/bin/sh
echo '{"event":"ready","version":1}'
echo '{"event":"permissions","inputMonitoring":true,"accessibility":true}'
while IFS= read -r line; do
  case "$line" in
    *'"cmd":"insert"'*)
      id=$(echo "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      echo '{"event":"inserted","id":"'"$id"'","ok":true,"method":"paste","reason":null}' ;;
    *'"cmd":"quit"'*) exit 0 ;;
  esac
done
FAKE_EOF
chmod 755 "$FAKE"

# A clean environment, as when Finder starts the app: no PATH node, no ORBIT_* overrides (except the fake helper).
OUT=$(env -i HOME="$HOME" PATH=/usr/bin:/bin ORBIT_HEADLESS_SMOKE=1 ORBIT_HOME="$DATA" ORBIT_KEYS_BIN="$FAKE" "$BIN" 2>"$DATA/stderr.txt")
CODE=$?
echo "$OUT"
[ "$CODE" -eq 0 ] || { echo "app-smoke: FAILED, exit $CODE"; tail -20 "$DATA/stderr.txt"; exit 1; }
case "$OUT" in "SMOKE OK http://127.0.0.1:"*) ;; *) echo "app-smoke: no SMOKE OK line"; exit 1 ;; esac
grep -q "Contents/Resources/node" "$DATA/stderr.txt" || { echo "app-smoke: the bundled node was not used"; exit 1; }

sleep 1
LEFT=$(pgrep -fl "$APP|Resources/node|dist/bin.mjs|fake-orbit-keys|orbit-resource-monitor" | awk 'FILENAME == ARGV[1] { existing[$1] = 1; next } ($1 ~ /^[0-9]+$/) && !($1 in existing)' "$DATA/before-pids" - || true)
if [ -n "$LEFT" ]; then echo "app-smoke: leftover processes:"; echo "$LEFT"; exit 1; fi
echo "app-smoke: OK, no leftover process (data: $DATA)"
