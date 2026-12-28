#!/bin/sh
# Fail when the old product name (ARK, Ark, ark as a word or word start) is in a tracked text file or path name.
# The product is Orbit (ADR-011). Allowed hits: scripts/product-name-allow.txt.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${1:-$(dirname "$HERE")}
cd "$ROOT" || exit 2
ALLOW=$HERE/product-name-allow.txt
# the old name at the start of a word: ARK, ark (any tail) or Ark not followed by a lower-case letter
PAT='(?<![A-Za-z])(?:ARK|ark)|(?<=\\[nrt])(?:ARK|ark)|Ark(?![a-z])|(?<=[a-z0-9_])ARK'
fail=0

SKIP=$(awk -F'\t' '$1=="path"{printf "%s%s",sep,$2; sep="|"}' "$ALLOW")
files=$(git ls-files | grep -vE "^($SKIP)(/|$)" | grep -vE '(^|/)pnpm-lock\.yaml$|(^|/)Cargo\.lock$')

# 1. path names
phits=$(echo "$files" | rg -P "$PAT")
if [ -n "$phits" ]; then echo "$phits" | head -30; echo "FAIL: path names"; fail=1; fi

# 2. text content (binary files are skipped by rg -I); a hit is allowed when its line matches a "line" entry
hits=$(echo "$files" | tr '\n' '\0' | xargs -0 rg -n -H -P --no-heading "$PAT" 2>/dev/null | grep -v "binary file matches" | cut -c1-240)
# lockfiles: no integrity lines
lhits=$(for l in pnpm-lock.yaml web/pnpm-lock.yaml desktop/pnpm-lock.yaml core/Cargo.lock; do [ -f "$l" ] && grep -v 'integrity:' "$l" | rg -P -n --no-heading "$PAT" | sed "s|^|$l:|"; done)
all=$(printf '%s\n%s\n' "$hits" "$lhits" | sed '/^$/d')
bad=$(echo "$all" | awk -F'\t' -v allow="$ALLOW" '
  BEGIN { while ((getline l < allow) > 0) { split(l, a, "\t"); if (a[1]=="line") re[n++]=a[2] } }
  { ok=0; for (i=0;i<n;i++) if ($0 ~ re[i]) { ok=1; break } if (!ok) print }')
if [ -n "$bad" ]; then echo "$bad" | head -50; echo "FAIL: old product name in $(echo "$bad" | wc -l | tr -d ' ') line(s)"; fail=1; fi

# 3. old MCP server id "orbit-code" and its relatives (orbitCode*, "orbit code"). ADR-022 renamed it to "orbit".
# "orbit-codex" is the Codex product and is not a hit. Only the fallback files of kind "idpath" may hold the old id.
ID_PAT='(?i:orbit[-_ ]?code)(?![xX])'
IDSKIP=$(awk -F'\t' '$1=="idpath"{printf "%s%s",sep,$2; sep="|"}' "$ALLOW")
idfiles=$(echo "$files" | grep -vE "^($IDSKIP)$")
idhits=$( { echo "$idfiles" | rg -P "$ID_PAT"; echo "$idfiles" | tr '\n' '\0' | xargs -0 rg -n -H -P --no-heading "$ID_PAT" 2>/dev/null | grep -v "binary file matches" | cut -c1-240; } | sed '/^$/d')
if [ -n "$idhits" ]; then echo "$idhits" | head -30; echo "FAIL: old id orbit-code in $(echo "$idhits" | wc -l | tr -d ' ') place(s) (ADR-022)"; fail=1; fi

if [ "$fail" -eq 0 ]; then echo "check-product-name: 0 hits"; fi
exit "$fail"
