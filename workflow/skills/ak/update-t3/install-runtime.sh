#!/usr/bin/env bash
# Installs a t3 runtime archive on this Linux machine and restarts t3code on it:
#   install-runtime.sh <dir>/t3-<commit12>-linux-<arch>.tar.gz
# deploy-runtime.sh copies the archive here and runs this. It unpacks at idle priority, so a busy
# host barely notices. On a failed /health it goes back to the previous runtime; on success it
# deletes every other runtime and refreshes the skills from ~/Projects/T3/t3code (cloned when
# missing). The last line is "[runtime] succeeded|failed: ...".
set -euo pipefail

root="$HOME/.t3/fork-runtime"
archive="${1:-}"
fail() { echo "[runtime] failed: $*"; exit 1; }

case "$(uname -m)" in
  x86_64) key=linux-x64 ;;
  aarch64 | arm64) key=linux-arm64 ;;
  *) fail "no archive is built for $(uname -m)" ;;
esac
[[ -f "$archive" ]] || fail "no archive at '$archive'"
name="$(basename "$archive" .tar.gz)"
version="${name#t3-}"
version="${version%-"$key"}"
[[ "$name" == "t3-$version-$key" && "$version" =~ ^[0-9a-f]+$ ]] || fail "$(basename "$archive") is not a $key archive"
# Without this the restart below would bring back whatever the unit runs and still pass /health.
systemctl --user show -p ExecStart t3code | grep -qF "$root/current/t3 " ||
  fail "t3code.service does not run $root/current/t3; move it off the source build first (update-t3 skill)"
port="$(sed -n 's/^T3CODE_PORT=//p' "$HOME/.t3/service.env" 2>/dev/null || true)"
port="${port:-3773}"

low=(nice -n 19)
command -v ionice >/dev/null && low+=(ionice -c 3)

mkdir -p "$root"
if [[ ! -x "$root/$version/t3" ]]; then
  tmp="$(mktemp -d "$root/.unpack.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  "${low[@]}" tar -xzf "$archive" -C "$tmp"
  rm -rf "$root/$version"
  mv "$tmp/$name" "$root/$version"
fi

previous="$(readlink "$root/current" 2>/dev/null || true)"
ln -sfn "$root/$version" "$root/current"
systemctl --user restart t3code

healthy() {
  for _ in $(seq 60); do
    curl -fsS -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null && return 0
    sleep 2
  done
  return 1
}

if ! healthy; then
  if [[ -n "$previous" && "$previous" != "$root/$version" && -x "$previous/t3" ]]; then
    ln -sfn "$previous" "$root/current"
    systemctl --user restart t3code
    fail "$version did not answer /health in 120s; back on $(basename "$previous")"
  fi
  fail "$version did not answer /health in 120s; see journalctl --user -u t3code"
fi

find "$root" -mindepth 1 -maxdepth 1 ! -name current ! -name "$version" -exec rm -rf {} +

# The skills reach each provider only through workflow-link.ts in this checkout.
refresh_skills() {
  local dir="$HOME/Projects/T3/t3code" branch out
  if [[ ! -d "$dir/.git" ]]; then
    git clone -q https://github.com/christinoleo/t3code.git "$dir" || return
  fi
  branch="$(git -C "$dir" branch --show-current)"
  [[ "$branch" == main ]] || { echo "$dir is on ${branch:-a detached HEAD}, not main"; return 1; }
  out="$(git -C "$dir" pull -q --ff-only origin main 2>&1)" ||
    { echo "git pull --ff-only in $dir: $(grep -m 1 -E '^(error|fatal):' <<<"$out" || tail -n 1 <<<"$out")"; return 1; }
  # Node before 22.18 skips the script's import.meta.main block, so a missing report is a failure.
  (cd "$dir" && node --experimental-strip-types scripts/workflow-link.ts) | grep '^workflow-link: ' ||
    { echo "workflow-link printed no report (node $(node --version 2>/dev/null))"; return 1; }
}
skills="$(refresh_skills 2>&1)" || fail "$version is installed, but the skills did not refresh: $(tail -n 1 <<<"$skills")"
echo "[runtime] succeeded: $version ($key); $(grep '^workflow-link: ' <<<"$skills")"
