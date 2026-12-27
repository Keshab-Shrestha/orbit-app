#!/bin/sh
# Smoke test of the speech-out engine (Kokoro q8). Needs the Kokoro files (121 MB). It also
# round-trips the audio through the Parakeet v3 model when that file exists.
# Usage: ORBIT_TTS_MODEL_DIR=/path/to/kokoro sh scripts/tts-smoke.sh
# Without the variable it looks in the app data folder. Without the files, the test skips.
# Output WAV files go to ORBIT_TTS_OUT_DIR, or to a new temp folder (the log prints the path).
set -eu
cd "$(dirname "$0")/../sidecar"
exec pnpm exec vp test run src/speech/tts/kokoro.fixture.test.ts --silent=false --reporter=verbose
