#!/usr/bin/env bash
# Installs one commit's runtime archives, built by build-runtime.sh, on every machine:
#   deploy-runtime.sh [<commit>] [--archives <dir>]   # commit defaults to origin/main
# Machines are the online Linux and Windows nodes on the tailnet that answer ssh and have
# ~/.t3/fork-runtime or the checkout; this machine counts too and goes last, since its restart can
# stop the server that started the run. Each gets its archive by scp and runs install-runtime.sh/.ps1,
# which also refreshes that machine's skills. Prints "[deploy] <host>: succeeded|failed|unreachable:
# ..." per machine, offline nodes included, and exits non-zero when a reachable machine failed. A
# machine that is off is skipped and catches up on the next deploy.
set -euo pipefail

self="$(readlink -f "${BASH_SOURCE[0]}")"
here="$(dirname "$self")"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=30 -o LogLevel=ERROR)
# scp -l is in Kbit/s; 16000 is the 2 MB/s the old download used, so a host serving production keeps its uplink.
scp_limit="${T3_DEPLOY_SCP_LIMIT:-16000}"

fail() { echo "[deploy] failed: $*"; exit 1; }

rev=origin/main
archives="$HOME/.t3/runtime-archives"
while (($#)); do
  case "$1" in
    --archives) archives="$2"; shift 2 ;;
    -*) fail "unknown option $1" ;;
    *) rev="$1"; shift ;;
  esac
done
repo="${T3_REPO:-$(git -C "$here" rev-parse --show-toplevel)}"
sha="$(git -C "$repo" rev-parse --verify --quiet "$rev^{commit}")" || fail "$rev is not a commit in $repo (git fetch first?)"
version="${sha:0:12}"
[[ -d "$archives" ]] || fail "no archives in $archives (run build-runtime.sh)"
archives="$(readlink -f "$archives")"

# Restarting t3code.service kills everything in its cgroup, this run included when the server
# started it; the run moves to a transient unit of its own and this shell follows its log.
if [[ -z "${T3_DEPLOY_DETACHED:-}" ]] && grep -Eq '/t3code\.service(/|$)' /proc/self/cgroup; then
  log="$archives/deploy-$version.log"
  : >"$log"
  tail -n +1 -F "$log" 2>/dev/null &
  status=0
  systemd-run --user --wait --collect --quiet --unit "t3-runtime-deploy-$version" \
    -p "StandardOutput=append:$log" -p "StandardError=append:$log" \
    --setenv T3_DEPLOY_DETACHED=1 --setenv "T3_REPO=$repo" --setenv "PATH=$PATH" \
    bash "$self" "$sha" --archives "$archives" || status=$?
  kill $! 2>/dev/null || true
  exit "$status"
fi

exec 9>"$archives/.deploy.lock"
flock -n 9 || fail "another deploy is running"

archive_for() { # <key> → path, or nothing
  local file
  case "$1" in win32-x64) file="t3-$version-$1.zip" ;; *) file="t3-$version-$1.tar.gz" ;; esac
  [[ -s "$archives/$file" ]] && echo "$archives/$file"
}
linux_key() {
  case "$1" in x86_64) echo linux-x64 ;; aarch64 | arm64) echo linux-arm64 ;; esac
}
report() { echo "[deploy] $1: $2"; }
failures=0
failed() { report "$1" "failed: $2"; failures=$((failures + 1)); }
# The installer's last line, or the reason it left none.
outcome() {
  local host="$1" out="$2" line
  line="$(grep -a '^\[runtime\] ' <<<"$out" | tail -n 1 || true)"
  case "$line" in
    "[runtime] succeeded: "*) report "$host" "${line#\[runtime\] }" ;;
    "[runtime] failed: "*) failed "$host" "${line#\[runtime\] failed: }" ;;
    *) failed "$host" "the installer stopped without a result: $(tail -n 1 <<<"$out")" ;;
  esac
}

deploy_linux() {
  local host="$1" arch="$2" key archive out
  key="$(linux_key "$arch")"
  [[ -n "$key" ]] || { failed "$host" "no archive is built for $arch"; return; }
  archive="$(archive_for "$key")" || { failed "$host" "no $key archive for $version in $archives (run build-runtime.sh)"; return; }
  # The upload goes outside fork-runtime, whose clean-up removes everything but the new runtime.
  if ! ssh -n "${ssh_opts[@]}" "$host" 'mkdir -p .t3/runtime-upload' ||
    ! scp -q -l "$scp_limit" "${ssh_opts[@]}" "$archive" "$here/install-runtime.sh" "$host:.t3/runtime-upload/"; then
    failed "$host" "copying the archive failed"
    return
  fi
  out="$(ssh -n "${ssh_opts[@]}" "$host" \
    "bash .t3/runtime-upload/install-runtime.sh .t3/runtime-upload/$(basename "$archive") 2>&1; rm -rf .t3/runtime-upload" || true)"
  outcome "$host" "$out"
}

deploy_windows() {
  local host="$1" archive out
  archive="$(archive_for win32-x64)" || { failed "$host" "no win32-x64 archive for $version in $archives (run build-runtime.sh)"; return; }
  if ! ssh -n "${ssh_opts[@]}" "$host" 'powershell -NoProfile -Command "New-Item -Force -ItemType Directory .t3\runtime-upload | Out-Null"' ||
    ! scp -q -l "$scp_limit" "${ssh_opts[@]}" "$archive" "$here/install-runtime.ps1" "$host:.t3/runtime-upload/"; then
    failed "$host" "copying the archive failed"
    return
  fi
  out="$(ssh -n "${ssh_opts[@]}" "$host" \
    "powershell -NoProfile -ExecutionPolicy Bypass -File .t3\\runtime-upload\\install-runtime.ps1 -Archive .t3\\runtime-upload\\$(basename "$archive") & powershell -NoProfile -Command \"Remove-Item -Recurse -Force .t3\\runtime-upload\"" 2>&1 || true)"
  outcome "$host" "$out"
}

is_t3_linux='test -d ~/.t3/fork-runtime -o -d ~/Projects/T3/t3code && uname -m || echo none'
is_t3_windows='powershell -NoProfile -Command "if ((Test-Path ~\.t3\fork-runtime) -or (Test-Path ~\Projects\T3\t3code)) { echo windows } else { echo none }"'

status_json="$(tailscale status --json 2>/dev/null)" || fail "tailscale status failed"
# One "<ssh name> <os> <online>" per node: the first label of its tailnet name, which ~/.ssh/config matches.
peers="$(jq -r '.Peer[] | select(.OS == "linux" or .OS == "windows") | "\(.DNSName | split(".")[0]) \(.OS) \(.Online)"' <<<"$status_json")"

echo "[deploy] t3-$version from $archives"
while read -r host os online; do
  [[ -n "$host" ]] || continue
  if [[ "$online" != true ]]; then
    report "$host" "unreachable: offline"
    continue
  fi
  probe="$is_t3_linux"
  [[ "$os" == windows ]] && probe="$is_t3_windows"
  if ! answer="$(ssh -n "${ssh_opts[@]}" "$host" "$probe" 2>/dev/null | tr -d '\r' | tail -n 1)" || [[ -z "$answer" ]]; then
    report "$host" "unreachable: skipped"
    continue
  fi
  [[ "$answer" == none ]] && continue
  if [[ "$os" == windows ]]; then deploy_windows "$host"; else deploy_linux "$host" "$answer"; fi
done <<<"$peers"

me="$(hostname -s)"
if [[ -d "$HOME/.t3/fork-runtime" || -d "$HOME/Projects/T3/t3code" ]]; then
  key="$(linux_key "$(uname -m)")"
  if archive="$(archive_for "$key")"; then
    outcome "$me" "$(bash "$here/install-runtime.sh" "$archive" 2>&1 || true)"
  else
    failed "$me" "no $key archive for $version in $archives (run build-runtime.sh)"
  fi
fi

((failures == 0)) || fail "$failures machine(s) did not take t3-$version"
echo "[deploy] succeeded: t3-$version"
