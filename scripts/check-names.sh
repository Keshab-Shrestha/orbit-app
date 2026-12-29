#!/bin/sh
# Fail when the upstream project name appears outside LICENSE, NOTICE and the allowlist.
# The name is built from parts so that this file does not contain it.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${1:-$(dirname "$HERE")}
cd "$ROOT" || exit 2
N=$(printf 't%s' 3)
U=$(printf 'T%s' 3)
ORG=$(printf 'ping%s' dotgg)
ALLOW=$HERE/rename-allow.txt
fail=0

# excluded paths from the allowlist
GLOBS=""
for p in $(awk -F'\t' '$1=="path"{print $2}' "$ALLOW"); do GLOBS="$GLOBS -g !$p -g !$p/**"; done
COMMON="--no-ignore --hidden -g !pnpm-lock.yaml -g !.git -g !.claude/worktrees -g !node_modules -g !target -g !.build -g !dist $GLOBS"

# 1. name as a word or identifier part (text files)
WORD="(?:(?<![A-Za-z0-9])|(?<=\\\\\\\\))(?i:$N)(?![0-9])|(?<=[a-z])$U(?![0-9])"
# 2. strict forms, also in binaries
STRICT="(?i)$N(code|tools|_code|_write)|(?i)$N\\.(codes|chat)|(?i)$ORG|$U[ _-]?(Code|CODE|Tools)"

hits=$(rg -P -n -o $COMMON "$WORD" . 2>/dev/null)
if [ -n "$hits" ]; then echo "$hits" | head -50; echo "FAIL: name as word in text files: $(echo "$hits" | wc -l | tr -d ' ') hit(s)"; fail=1; fi

# the lockfiles are checked without their random hashes
for l in pnpm-lock.yaml web/pnpm-lock.yaml; do
  [ -f "$l" ] || continue
  lhits=$(sed -E 's/(integrity|packageExtensionsChecksum): sha[0-9]+-[A-Za-z0-9+\/=]+//g' "$l" | rg -P -n -o "$WORD|$STRICT" 2>/dev/null)
  if [ -n "$lhits" ]; then echo "$lhits" | head; echo "FAIL: $l"; fail=1; fi
done

bhits=$(rg -P -a -l $COMMON "$STRICT" . 2>/dev/null)
if [ -n "$bhits" ]; then echo "$bhits" | head -30; echo "FAIL: strict name forms in $(echo "$bhits" | wc -l | tr -d ' ') file(s)"; fail=1; fi

# 3. file and directory names
nhits=$(find . -path ./.git -prune -o -path ./.claude/worktrees -prune -o -path '*/node_modules' -prune -o -path '*/dist' -prune -o -path '*/target' -prune -o -path '*/.build' -prune -o -iname "*$N*" -print 2>/dev/null | grep -viE '(u?int|float)32' | grep -vE "^\./($(awk -F'\t' '$1=="path"{printf "%s%s",sep,$2; sep="|"}' "$ALLOW"))(/|$)" )
if [ -n "$nhits" ]; then echo "$nhits" | head -30; echo "FAIL: path names"; fail=1; fi

masked=$(rg -P -o -a --no-ignore --hidden -g '!.git' -g '!.claude/worktrees' -g '!node_modules' -g '!target' -g '!.build' -g '!dist' -i "$N" . 2>/dev/null | wc -l | tr -d ' ')
echo "info: raw case-insensitive occurrences (all allowed classes, binaries included): $masked"
if [ "$fail" -eq 0 ]; then echo "check-names: 0 hits"; fi
exit "$fail"
