#!/bin/sh
# Smoke test of the default speech model (Parakeet TDT 0.6B v3). Needs the model file (740 MB).
# Usage: ORBIT_STT_MODEL_FILE=/path/parakeet-tdt-0.6b-v3-Q8_0.gguf sh scripts/stt-smoke.sh
# Without the variable it looks in the app data folder. Without the file, the test skips.
set -eu
cd "$(dirname "$0")/../sidecar"
exec pnpm exec vp test run src/speech/parakeetV3.fixture.test.ts --silent=false --reporter=verbose
