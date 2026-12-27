#!/bin/sh
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ ! -f "$repo_dir/web/dist/index.html" ]; then
  echo "Build the web app with pnpm build:web before starting the fixture." >&2
  exit 1
fi

fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/orbit-fixture.XXXXXX")
echo "Fixture files are stored in $fixture_dir"
cd "$repo_dir"
exec cargo run --locked --manifest-path core/Cargo.toml -p orbit-proxy --example fixture_rig -- \
  "$fixture_dir" "$repo_dir/sidecar" "$(command -v node)"
