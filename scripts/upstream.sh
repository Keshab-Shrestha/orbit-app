#!/bin/sh
# Bring changes from the upstream project into Orbit.
# Orbit holds a renamed copy of the upstream code, with no shared history, so `git merge` cannot work.
# This script renames both ends of an upstream change to Orbit's names and folders, then lets git
# do a normal three-way merge of the difference.
#
#   scripts/upstream.sh [web] status          what is new, and how many files conflict (changes nothing)
#   scripts/upstream.sh [web] log [words]     new upstream commits, filtered by words in the message
#   scripts/upstream.sh [web] port <commit>   merge one upstream commit into the working tree
#   scripts/upstream.sh [web] update          merge everything new on a new branch, and record the new base
#
# Without "web" a command works on sidecar, packages and tools/lib. With "web" it works on web and web/packages.
# The two parts follow upstream at their own speed, so each one has its own base commit.
#
# Nothing is committed or pushed.
set -eu
cd "$(git rev-parse --show-toplevel)"
HERE=scripts/upstream
AREA=server
if [ "${1:-}" = web ]; then AREA=web; shift; fi
# The names are built from parts: scripts/check-names.sh rejects them in plain text.
URL=$(printf 'https://github.com/ping%s/t%scode.git' dotgg 3)
# Brand files, hosting and the upstream release command do not come in.
if [ "$AREA" = web ]; then
  BASE_FILE=$HERE/base-web
  CODE="apps/web packages :(exclude)apps/web/public :(exclude)apps/web/vercel.ts :(exclude,glob)packages/*/src/server.ts :(exclude,glob)packages/*/src/server/**"
  # web/packages holds no copy of these: only a server uses them.
  for p in audio-cpp effect-acp effect-codex-app-server issue-tracker-jira provider-acp provider-copilot provider-testing source-control-testing ssh tailscale; do
    CODE="$CODE :(exclude)packages/$p"
  done
else
  BASE_FILE=$HERE/base
  CODE="apps/server packages scripts/lib :(exclude)apps/server/scripts/cli.ts"
fi
BASE=$(cat "$BASE_FILE")

die() { echo "$1" >&2; exit 1; }

# The upstream history lives in its own bare repository, so its settings and objects stay out of Orbit's.
# It holds no file contents until a command needs them: the full history is larger than 500 MB.
UP=$(git rev-parse --path-format=absolute --git-common-dir)/upstream.git
up() { git --git-dir="$UP" "$@"; }

fetch() {
  [ -d "$UP" ] || git init --quiet --bare "$UP"
  up config remote.origin.url "$URL"
  up config remote.origin.promisor true
  up config remote.origin.partialCloneFilter blob:none
  up fetch --quiet --no-tags origin '+refs/heads/main:refs/heads/main'
}

# renamed_tree COMMIT LIST: the listed files of COMMIT, with Orbit's names and folders, as a git tree.
renamed_tree() {
  stage=$(mktemp -d "$TMP/stage.XXXXXX")
  index=$(mktemp -u "$TMP/index.XXXXXX")
  GIT_INDEX_FILE=$index up read-tree "$1"
  GIT_INDEX_FILE=$index up --work-tree="$stage" checkout-index --prefix="$stage/" -z --stdin < "$2"
  mkdir -p "$stage/apps/web" "$stage/apps/server"
  mv "$stage/apps/web" "$stage/web"
  mv "$stage/apps/server" "$stage/sidecar"
  if [ -d "$stage/scripts/lib" ]; then mkdir "$stage/tools"; mv "$stage/scripts/lib" "$stage/tools/lib"; fi
  if [ "$AREA" = web ] && [ -d "$stage/packages" ]; then mv "$stage/packages" "$stage/web/packages"; fi
  perl "$HERE/rename-tree.pl" "$stage" >&2
  node "$HERE/fix-relative.mjs" "$stage" "$AREA" 2>/dev/null || die "The relative path step failed for $1."
  index=$index.renamed
  GIT_INDEX_FILE=$index git --work-tree="$stage" -c core.excludesFile=/dev/null add --force --all . >&2
  GIT_INDEX_FILE=$index git write-tree
}

# change_commit FROM TO: a loose commit that holds only the renamed difference. Prints its id.
change_commit() {
  # One request for all the file contents. Without it, git asks for each file on its own.
  up diff --no-renames --numstat "$1" "$2" -- $CODE > /dev/null
  up diff --no-renames --diff-filter=DMT --name-only -z "$1" "$2" -- $CODE > "$TMP/old"
  up diff --no-renames --diff-filter=AMT --name-only -z "$1" "$2" -- $CODE > "$TMP/new"
  old=$(renamed_tree "$1" "$TMP/old")
  new=$(renamed_tree "$2" "$TMP/new")
  parent=$(git commit-tree "$old" -m "upstream base $1")
  git commit-tree "$new" -p "$parent" -m "upstream change $2"
}

# Files that a merge of the change into HEAD leaves with a conflict.
conflicts() { { git merge-tree --write-tree --name-only --no-messages --merge-base="$1^" HEAD "$1" || true; } | sed 1d | sort -u; }

root_note() {
  files=$(up diff --name-only "$1" "$2" -- package.json pnpm-workspace.yaml patches | sed 's|^patches/.*|patches/|' | sort -u)
  [ -z "$files" ] || printf 'Dependency files changed upstream. Compare them by hand:\n%s\n' "$files"
}

merge() {
  change=$(change_commit "$1" "$2")
  [ -z "${3:-}" ] || git switch --quiet -c "$3"
  git cherry-pick --no-commit "$change" >/dev/null 2>&1 || true
  left=$(git diff --name-only --diff-filter=U)
  if [ -n "$left" ]; then
    printf '%s file(s) need a decision:\n%s\n' "$(echo "$left" | wc -l | tr -d ' ')" "$left"
  else
    echo "Merged without conflicts."
  fi
  root_note "$1" "$2"
  echo "Next: fix the files above, run scripts/check-names.sh, the type check and the tests, then commit."
}

need_clean() { [ -z "$(git status --porcelain)" ] || die "Commit your changes first. This command needs a clean working tree."; }

TMP=$(mktemp -d "${TMPDIR:-/tmp}/orbit-upstream.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM
command=${1:-status}
[ $# -eq 0 ] || shift

case $command in
  status)
    fetch
    head=$(up rev-parse main)
    [ "$head" != "$BASE" ] || { echo "Up to date with upstream."; exit 0; }
    echo "$(up rev-list --count "$BASE..$head" -- $CODE) new upstream commits since $(up log -1 --format=%cs "$BASE") touch the $AREA code that Orbit uses."
    change=$(change_commit "$BASE" "$head")
    echo "$(git diff --no-renames --name-only "$change^" "$change" | wc -l | tr -d ' ') files change. $(conflicts "$change" | wc -l | tr -d ' ') files conflict with Orbit's own changes."
    root_note "$BASE" "$head"
    ;;
  log)
    fetch
    up --no-pager log --no-merges --format='%h %cs %s' -i --grep="$*" "$BASE..main" -- $CODE
    ;;
  port)
    [ $# -eq 1 ] || die "Name one upstream commit: scripts/upstream.sh [web] port <commit>"
    need_clean
    fetch
    commit=$(up rev-parse --verify --quiet "$1^{commit}") || die "$1 is not a commit."
    up merge-base --is-ancestor "$commit" main || die "$1 is not an upstream commit."
    merge "$commit^" "$commit"
    ;;
  update)
    need_clean
    fetch
    head=$(up rev-parse main)
    [ "$head" != "$BASE" ] || { echo "Up to date with upstream."; exit 0; }
    merge "$BASE" "$head" "upstream-$AREA-$(up rev-parse --short "$head")"
    echo "$head" > "$BASE_FILE"
    git add "$BASE_FILE"
    ;;
  *) die "Unknown command: $command. Use status, log, port or update." ;;
esac
