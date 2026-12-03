#!/usr/bin/env bash
# Installs the fork-runtime archive for this Linux machine and restarts t3code on it:
#   ssh <host> 'bash -s' < install-runtime.sh            # newest archive
#   ssh <host> 'bash -s -- <commit12>' < install-runtime.sh
# Downloads at T3_RUNTIME_RATE (curl --limit-rate, default 2M) and unpacks at idle priority, so a
# busy host barely notices. On a failed /health it goes back to the previous runtime; on success it
# deletes every other runtime. The last line is "[runtime] succeeded|failed: ...".
set -euo pipefail

repo=christinoleo/t3code
root="$HOME/.t3/fork-runtime"
want="${1:-}"
fail() { echo "[runtime] failed: $*"; exit 1; }

case "$(uname -m)" in
  x86_64) key=linux-x64 ;;
  aarch64 | arm64) key=linux-arm64 ;;
  *) fail "no archive is built for $(uname -m)" ;;
esac
port="$(sed -n 's/^T3CODE_PORT=//p' "$HOME/.t3/service.env" 2>/dev/null || true)"
port="${port:-3773}"

url="$(curl -fsSL "https://api.github.com/repos/$repo/releases/tags/fork-runtime" |
  grep -o "https://[^\"]*/t3-${want:-[0-9a-f]*}-$key\.tar\.gz" | head -n 1 || true)"
[[ -n "$url" ]] || fail "fork-runtime has no $key archive${want:+ for $want} (is the Fork runtime workflow still running?)"
name="$(basename "$url" .tar.gz)"
version="${name#t3-}"
version="${version%-"$key"}"

low=(nice -n 19)
command -v ionice >/dev/null && low+=(ionice -c 3)

mkdir -p "$root"
if [[ ! -x "$root/$version/t3" ]]; then
  tmp="$(mktemp -d "$root/.download.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  "${low[@]}" curl -fsSL --retry 3 --limit-rate "${T3_RUNTIME_RATE:-2M}" -o "$tmp/archive.tar.gz" "$url"
  "${low[@]}" tar -xzf "$tmp/archive.tar.gz" -C "$tmp"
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
echo "[runtime] succeeded: $version ($key)"
