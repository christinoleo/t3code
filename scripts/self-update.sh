#!/usr/bin/env bash
# The in-app Update: fast-forwards the source checkout to origin/main, merges upstream/main into it
# and pushes the merge, then hands the new HEAD to the update-t3 skill's auto-deploy.sh, which builds
# it on omarchy and installs it on every machine. The server starts this through systemd-run,
# outside its own cgroup, and reads the "[source-update]" lines of the log as the run's progress.
set -euo pipefail

checkout="${T3CODE_SOURCE_CHECKOUT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
run_id="${T3CODE_SOURCE_UPDATE_RUN_ID:-manual-$(date +%s)}"
step="starting"

echo "[source-update] started $run_id"

finish() {
  local status=$?
  local now
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "[source-update] failed $run_id $now ${failure:-Failed while $step (exit $status).}"
}
trap finish EXIT
# systemd stops the unit with SIGTERM, on Cancel and when RuntimeMaxSec runs out.
trap 'failure="Stopped while $step: cancelled, or it ran too long."; exit 143' TERM INT

fail() {
  failure="$1"
  echo "$1" >&2
  exit 1
}

# The pull can rewrite this file while it runs, so bash must parse all of it first.
main() {
  # Node for the skill linking comes with Vite+, which is installed per user and not on the unit's PATH.
  if [ -f "$HOME/.config/vite-plus/env" ]; then
    # shellcheck disable=SC1091
    . "$HOME/.config/vite-plus/env"
  fi
  cd "$checkout"
  echo "Updating $checkout"

  step="checking the working tree"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    fail "The checkout has uncommitted changes; commit or discard them first."
  fi
  branch="$(git symbolic-ref --quiet --short HEAD || true)"
  [ "$branch" = "main" ] || fail "The checkout is on '${branch:-a detached HEAD}', not main."

  step="fetching"
  local has_upstream=""
  git fetch origin main
  if git remote get-url upstream >/dev/null 2>&1; then
    has_upstream=1
    git fetch upstream main
  fi

  step="pulling origin/main"
  if ! git merge-base --is-ancestor HEAD origin/main; then
    fail "main has commits origin/main lacks, so it cannot fast-forward; push or reset them first."
  fi
  git merge --ff-only origin/main

  # Merge, never rebase: main is published and other machines clone it.
  if [ -n "$has_upstream" ] && ! git merge-base --is-ancestor upstream/main HEAD; then
    step="merging upstream/main"
    if ! git merge --no-edit upstream/main; then
      git merge --abort || true
      fail "upstream/main does not merge cleanly; press Update again to have an agent resolve it."
    fi
    step="pushing the merge to origin"
    if ! git push origin main; then
      git reset --hard origin/main
      fail "Could not push the upstream merge to origin; the merge was undone."
    fi
  fi

  # Skills are not part of the server, so a linking problem never blocks the update.
  node scripts/workflow-link.ts || echo "Linking workflow skills failed; run vp run workflow:link." >&2

  # exec skips the EXIT trap; auto-deploy.sh logs this run's outcome itself.
  T3CODE_SOURCE_CHECKOUT="$checkout" T3CODE_SOURCE_UPDATE_RUN_ID="$run_id" \
    T3CODE_SOURCE_UPDATE_TARGET="$(git rev-parse HEAD)" \
    exec bash "$checkout/workflow/skills/ak/update-t3/auto-deploy.sh"
}

main "$@"; exit
