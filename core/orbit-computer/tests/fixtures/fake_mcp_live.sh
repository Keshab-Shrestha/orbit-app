#!/bin/sh
# Fake live driver for tests. Never the real driver. Mode comes from the file `mode` next to this script.
# It writes its pid to `pid` and appends each request line to `calls.log`. It posts no input.
dir=$(dirname "$0")
mode=$(cat "$dir/mode" 2>/dev/null || echo ok)
if [ "$1" = telemetry ]; then
  echo "$1 $2" >> "$dir/telemetry.log"
  if [ "$1 $2" = "telemetry status" ]; then
    if [ "$mode" = telemetry_on ]; then echo "Telemetry: enabled (source: default)"; else echo "Telemetry: disabled (source: persisted)"; fi
  fi
  exit 0
fi
echo $$ > "$dir/pid"
env > "$dir/env.log"
names='"get_window_state","list_windows","click","type_text","press_key","scroll","set_value","move_cursor","launch_app","kill_app"'
list=$(printf '%s' "$names" | sed 's/"\([a-z_]*\)"/{"name":"\1"}/g')
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$dir/calls.log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"fake","version":"0"}}}\n' "$id" ;;
    *'"method":"tools/list"'*) printf 'noise\n{"jsonrpc":"2.0","id":%s,"result":{"tools":[%s]}}\n' "$id" "$list" ;;
    *'"method":"tools/call"'*)
      tool=$(printf '%s' "$line" | sed -n 's/.*"name":"\([a-z_]*\)".*/\1/p')
      case "$mode:$tool" in
        hang:click|hang:type_text) sleep 60 ;;
        crash:click|crash:type_text) exit 3 ;;
        big:click) head -c 1100000 /dev/zero | tr '\0' 'a'; printf '\n' ;;
        rpcerror:click) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32602,"message":"bad"}}\n' "$id" ;;
        rb_*:click|rb_*:type_text|rb_*:set_value) printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{}}}\n' "$id" ;;
        noeffect:click|lookgone:click) printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{}}}\n' "$id" ;;
        *:launch_app)
          bid=$(printf '%s' "$line" | sed -n 's/.*"bundle_id":"\([^"]*\)".*/\1/p')
          nm=$(printf '%s' "$line" | sed -n 's/.*"arguments":{"name":"\([^"]*\)".*/\1/p')
          wl='[]'; [ "$mode" = launchwin ] && wl='[{"window_id":8,"pid":42,"layer":0,"is_on_screen":true,"z_index":5}]'
          printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"pid":42,"bundle_id":"%s","name":"%s","windows":%s,"launch_state":"window_ready"}}}\n' "$id" "${bid:-org.example.orbit.screenfixture}" "${nm:-Fixture}" "$wl" ;;
        scenario:press_key)
          # The owner scenarios: cmd+shift+l shows Downloads, cmd+l moves the focus to the address bar. The state is a file.
          case "$line" in
            *'"key":"l"'*'"shift"'*|*'"shift"'*'"key":"l"'*) echo Downloads > "$dir/title" ;;
            *'"key":"l"'*) echo addr > "$dir/focus" ;;
          esac
          printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"effect":"confirmed"}}}\n' "$id" ;;
        scenario:get_window_state)
          title=$(cat "$dir/title" 2>/dev/null || echo Start)
          focus=1; [ "$(cat "$dir/focus" 2>/dev/null)" = addr ] && focus=2
          printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"snapshot_id":"s0000002a","window_title":"%s","focused_element_index":%s,"elements":[{"element_index":1,"element_token":"s0000002a:1","role":"AXWebArea","label":"Content"},{"element_index":2,"element_token":"s0000002a:2","role":"AXTextField","label":"Address and search bar"},{"element_index":3,"element_token":"s0000002a:3","role":"AXStaticText","label":"%s"}]}}}\n' "$id" "$title" "$focus" "$title" ;;
        *:list_windows) printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"windows":[{"window_id":3,"pid":99,"layer":0,"is_on_screen":true,"z_index":9},{"window_id":7,"pid":42,"layer":0,"is_on_screen":true,"z_index":1},{"window_id":8,"pid":42,"layer":0,"is_on_screen":true,"z_index":5},{"window_id":9,"pid":42,"layer":25,"is_on_screen":true,"z_index":50}]}}}\n' "$id" ;;
        *:get_window_state)
          n=$(cat "$dir/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$dir/n"
          if [ "$mode" = lookgone ] && [ "$n" -gt 1 ]; then
            printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":true,"structuredContent":{}}}\n' "$id"
            continue
          fi
          vf=''; l1=Count
          case "$mode" in rb_*) vf=',"value":""' ;; esac
          if [ "$n" -gt 1 ]; then
            case "$mode" in
              rb_hi) vf=',"value":"hi"' ;;
              rb_novalue) vf='' ;;
              rb_shift) l1=Moved ;;
            esac
          fi
          fi=',"focused_element_index":2'; [ "$mode" = nofocus ] && fi=''
          tm=''
          case "$mode" in text|nofocus) tm=',"tree_markdown":"- [1] AXButton \"Count\"\n  - AXStaticText = \"84\" (Result)\n  - AXStaticText = \"hunter2\" (Password)\n"' ;; esac
          l3='No token'; [ "$mode" = nofocus ] && l3=Other
          printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"snapshot_id":"s0000002a"%s%s,"elements":[{"element_index":1,"element_token":"s0000002a:1","role":"AXButton","label":"%s"},{"element_index":2,"element_token":"s0000002a:2","role":"AXTextField","label":"Name"%s},{"element_index":3,"element_token":"bad:3","role":"AXButton","label":"%s"}]}}}\n' "$id" "$fi" "$tm" "$l1" "$vf" "$l3" ;;
        *) printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":false,"structuredContent":{"effect":"confirmed"}}}\n' "$id" ;;
      esac ;;
  esac
done
