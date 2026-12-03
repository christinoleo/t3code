#!/usr/bin/env bash
# The server's automatic update: fast-forwards the source checkout to one origin/main commit, then
# runs that commit's build-runtime.sh and deploy-runtime.sh. It never merges upstream or pushes.
# The server starts it in a transient unit, outside its own cgroup, with T3CODE_SOURCE_CHECKOUT,
# T3CODE_SOURCE_UPDATE_TARGET (the commit) and T3CODE_SOURCE_UPDATE_RUN_ID, and reads its
# "[source-update]" lines and the deploy's "[deploy] <host>: ..." lines as the run's progress.
set -euo pipefail
shopt -s lastpipe

checkout="${T3CODE_SOURCE_CHECKOUT:?}"
target="${T3CODE_SOURCE_UPDATE_TARGET:?}"
run_id="${T3CODE_SOURCE_UPDATE_RUN_ID:-manual-$(date +%s)}"
# A transient unit gets the user manager's PATH, which lacks ~/.local/bin.
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
step="starting"
success=""

echo "[source-update] started $run_id"
echo "[source-update] target $target"

finish() {
  local status=$?
  local now
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [ "$status" -eq 0 ]; then
    echo "[source-update] succeeded $run_id $now $success"
  else
    echo "[source-update] failed $run_id $now ${failure:-Failed while $step (exit $status).}"
  fi
}
trap finish EXIT
trap 'failure="Stopped while $step: cancelled, or it ran too long."; exit 143' TERM INT

fail() {
  failure="$1"
  echo "$1" >&2
  exit 1
}

# The fast-forward can rewrite this file while it runs, so bash must parse all of it first.
main() {
  cd "$checkout"
  local short="${target:0:12}"

  step="fast-forwarding the checkout"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    fail "The checkout at $checkout has uncommitted changes, so it cannot fast-forward to $short."
  fi
  local branch
  branch="$(git symbolic-ref --quiet --short HEAD || true)"
  [ "$branch" = "main" ] || fail "The checkout at $checkout is on '${branch:-a detached HEAD}', not main."
  git merge-base --is-ancestor HEAD "$target" ||
    fail "main at $checkout has commits origin/main lacks, so it cannot fast-forward to $short."
  git merge --ff-only --quiet "$target"
  local here="$checkout/workflow/skills/ak/update-t3"

  step="building $short"
  local line="" result="" status=0
  bash "$here/build-runtime.sh" "$target" | while IFS= read -r line; do
    printf '%s\n' "$line"
    result="$line"
  done || status=$?
  [ "$status" -eq 0 ] || fail "Building $short failed: ${result#\[build\] failed: }"

  step="deploying $short"
  local failures=()
  bash "$here/deploy-runtime.sh" "$target" | while IFS= read -r line; do
    printf '%s\n' "$line"
    result="$line"
    case "$line" in
      "[deploy] failed: "*) ;;
      "[deploy] "*": failed: "*)
        line="${line#\[deploy\] }"
        failures+=("${line%%: failed: *}: ${line#*: failed: }")
        ;;
    esac
  done || status=$?
  if [ "$status" -ne 0 ]; then
    [ "${#failures[@]}" -gt 0 ] || fail "Deploying $short failed: ${result#\[deploy\] failed: }"
    local joined
    joined="$(printf '%s; ' "${failures[@]}")"
    fail "$short did not install on ${joined%; }."
  fi
  success="Deployed $(git log -1 --format='%h %s' "$target")"
}

main "$@"; exit
