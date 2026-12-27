#!/bin/sh
# Fake driver for tests. Never the real driver. Mode comes from the file `mode` next to this script.
# It appends each request line to `calls.log` next to this script.
dir=$(dirname "$0")
mode=$(cat "$dir/mode" 2>/dev/null || echo ok)
if [ "$1" = telemetry ]; then
  if [ "$1 $2" = "telemetry status" ]; then
    if [ "$mode" = telemetry_on ]; then echo "Telemetry: enabled (source: default)"; else echo "Telemetry: disabled (source: persisted)"; fi
  fi
  exit 0
fi
base='"get_window_state","list_windows","click","type_text","press_key","scroll","set_value","launch_app"'
case "$mode" in
  missing) tools="$base,\"move_pointer\",\"kill_app\"" ;;
  *) tools="$base,\"move_cursor\",\"kill_app\",\"run_script\"" ;;
esac
[ "$mode" = hang ] && exec sleep 60
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$dir/calls.log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"fake","version":"0"}}}\n' "$id" ;;
    *'"method":"tools/list"'*)
      list=$(printf '%s' "$tools" | sed 's/"\([a-z_]*\)"/{"name":"\1"}/g')
      printf 'not json noise\n'
      printf '{"jsonrpc":"2.0","method":"notifications/message","params":{}}\n'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[%s]}}\n' "$id" "$list" ;;
    *'"method":"tools/call"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"Accessibility: not granted"}]}}\n' "$id" ;;
  esac
done
