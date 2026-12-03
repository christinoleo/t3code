#!/usr/bin/env bash
# Builds the three t3 runtime archives of one commit on omarchy, with no GitHub:
#   build-runtime.sh [<commit>] [--out <dir>]     # commit defaults to origin/main
# Leaves t3-<commit12>-{linux-x64.tar.gz,win32-x64.zip,linux-arm64.tar.gz} in <dir>
# (default ~/.t3/runtime-archives). An archive already there is reused, so a commit builds once.
# linux-x64 and win32-x64 build here; linux-arm64 builds on $T3_ARM64_HOST (default engage),
# started over ssh and copied back. Both build in an Ubuntu container at idle priority, from
# `git archive` of the commit, never from a live checkout. The last line is
# "[build] succeeded|reused|failed: ...", and a failure exits non-zero.
set -euo pipefail

self="$(readlink -f "${BASH_SOURCE[0]}")"
cache="${T3_RUNTIME_BUILD_DIR:-$HOME/.cache/t3-runtime-build}"
arm64_host="${T3_ARM64_HOST:-engage}"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30)

fail() { echo "[build] failed: $*"; exit 1; }
log() { echo "[build] $*" >&2; }

inside() {
  local dir="$1" version="$2"; shift 2
  cd "$dir/src"
  local filters=(--filter=t3... --filter=@t3tools/scripts...)
  if [[ "${1:-}" == bundle ]]; then
    shift
    vp install "${filters[@]}" --filter=@t3tools/web...
    vp run --filter t3 build
  else
    vp install "${filters[@]}"
  fi
  local key platform arch rust_target exe_target name
  for key in "$@"; do
    case "$key" in
      linux-x64) platform=linux arch=x64 rust_target="" exe_target="" ;;
      linux-arm64) platform=linux arch=arm64 rust_target="" exe_target="" ;;
      win32-x64) platform=win arch=x64 rust_target=x86_64-pc-windows-gnu exe_target=win-x64 ;;
      *) echo "unknown key $key" >&2; return 1 ;;
    esac
    name="t3-resource-monitor${rust_target:+.exe}"
    cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml \
      ${rust_target:+--target "$rust_target"}
    # build-cli-archive copies the whole directory into the archive, so each key gets its own.
    mkdir -p "$dir/work/monitor-$key/$key"
    cp "native/resource-monitor/target/${rust_target:+$rust_target/}release/$name" "$dir/work/monitor-$key/$key/$name"
    T3CODE_TELEMETRY_CHANNEL=dev node apps/server/scripts/cli.ts build-exe --verbose \
      ${exe_target:+--target "$exe_target"}
    node scripts/build-cli-archive.ts --platform "$platform" --arch "$arch" --version "$version" \
      --resource-monitor-dir "$dir/work/monitor-$key" --output-dir "$dir/work/out"
  done
}

# The builder image: Ubuntu like the old CI runners (the Linux archive copies libatomic from its
# dpkg package), Vite+ with the commit's Node, Rust, and mingw for the Windows resource monitor.
builder_image() {
  local node="$1" dockerfile tag
  read -r -d '' dockerfile <<'EOF' || true
FROM ubuntu:24.04
ARG NODE
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git zip unzip \
      xz-utils patchelf libatomic1 build-essential python3 \
 && if [ "$(dpkg --print-architecture)" = amd64 ]; then apt-get install -y --no-install-recommends gcc-mingw-w64-x86-64; fi \
 && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup VP_HOME=/opt/vite-plus VP_NODE_MANAGER=yes
RUN curl --proto '=https' -fsSL https://sh.rustup.rs | CARGO_HOME=/opt/cargo sh -s -- -y --no-modify-path --profile minimal \
 && if [ "$(dpkg --print-architecture)" = amd64 ]; then /opt/cargo/bin/rustup target add x86_64-pc-windows-gnu; fi
RUN curl -fsSL https://vite.plus | bash
ENV PATH=/opt/vite-plus/bin:/opt/cargo/bin:$PATH
RUN mkdir /tmp/pin && cd /tmp/pin && printf '{"engines":{"node":"%s"}}' "$NODE" > package.json \
 && node --version && vp pm cache dir && cd / && rm -rf /tmp/pin && chmod -R a+rwX /opt/vite-plus /opt/rustup
EOF
  tag="t3-runtime-builder:$(sha256sum <<<"$node $dockerfile" | cut -c1-12)"
  if ! docker image inspect "$tag" >/dev/null 2>&1; then
    log "building the builder image $tag"
    docker build -q --build-arg "NODE=$node" -t "$tag" - <<<"$dockerfile" >&2 || return 1
    docker images --format '{{.Repository}}:{{.Tag}}' t3-runtime-builder | grep -vxF "$tag" |
      xargs -r docker rmi >/dev/null 2>&1 || true
  fi
  echo "$tag"
}

# Every step returns on failure: callers run this under `||`, where set -e is off.
container() {
  local version="$1"; shift
  local dir="$cache/$version" node image
  node="$(sed -nE 's/^ *"node": *"([^"]+)".*/\1/p' "$dir/src/package.json" | head -n 1)"
  image="$(builder_image "$node")" || return 1
  mkdir -p "$dir/out" "$dir/work" "$cache/home" || return 1
  # One mount for the source and the pnpm store, so pnpm hardlinks instead of copying.
  # A memory cap makes a build fail on its own instead of pushing a busy host into the OOM killer.
  docker run --rm --name "t3-runtime-build-$version-$(hostname -s)" \
    --memory "${T3_BUILD_MEMORY:-6g}" --memory-swap "${T3_BUILD_MEMORY:-6g}" \
    --user "$(id -u):$(id -g)" -e HOME=/cache/home -e CI=1 -e CARGO_HOME=/cache/home/.cargo \
    -v "$cache:/cache" -v "$self:/build-runtime.sh:ro" \
    "$image" nice -n 19 ionice -c 3 bash /build-runtime.sh --inside "/cache/$version" "$version" "$@" ||
    return 1
  if compgen -G "$dir/work/out/*" >/dev/null; then mv "$dir/work/out/"* "$dir/out/" || return 1; fi
}

remote_arm64() {
  local sha="$1" version="$2" src="$3" out="$4"
  local dir=".cache/t3-runtime-build/$version"
  ssh "${ssh_opts[@]}" "$arm64_host" "rm -rf $dir && mkdir -p $dir/src"
  git -C "$repo" archive --format=tar "$sha" -- . ':(exclude).repos' | gzip -1 |
    ssh "${ssh_opts[@]}" "$arm64_host" "tar -xz -C $dir/src"
  tar -C "$src" -cz apps/server/dist | ssh "${ssh_opts[@]}" "$arm64_host" "tar -xz -C $dir/src"
  scp -q "${ssh_opts[@]}" "$self" "$arm64_host:$dir/build-runtime.sh"
  ssh "${ssh_opts[@]}" "$arm64_host" \
    "T3_BUILD_MEMORY=${T3_ARM64_BUILD_MEMORY:-3g} bash $dir/build-runtime.sh --container $version linux-arm64"
  scp -q "${ssh_opts[@]}" "$arm64_host:$dir/out/t3-$version-linux-arm64.tar.gz" "$out/.t3-$version-linux-arm64.tar.gz"
  mv "$out/.t3-$version-linux-arm64.tar.gz" "$out/t3-$version-linux-arm64.tar.gz"
}

case "${1:-}" in
  --inside) shift; inside "$@"; exit ;;
  --container) shift; container "$@"; exit ;;
esac

rev=origin/main
out="$HOME/.t3/runtime-archives"
while (($#)); do
  case "$1" in
    --out) out="$2"; shift 2 ;;
    -*) fail "unknown option $1" ;;
    *) rev="$1"; shift ;;
  esac
done

repo="${T3_REPO:-$(git -C "$(dirname "$self")" rev-parse --show-toplevel)}"
sha="$(git -C "$repo" rev-parse --verify --quiet "$rev^{commit}")" || fail "$rev is not a commit in $repo (git fetch first?)"
version="${sha:0:12}"
mkdir -p "$out" "$cache"
out="$(readlink -f "$out")"
# One build at a time per host: runs with different --out dirs share the work dirs here and on engage.
exec 9>"$cache/.lock"
flock 9

file() { case "$1" in win32-x64) echo "t3-$version-$1.zip" ;; *) echo "t3-$version-$1.tar.gz" ;; esac; }
missing=()
for key in linux-x64 win32-x64 linux-arm64; do
  [[ -s "$out/$(file "$key")" ]] || missing+=("$key")
done
if ((${#missing[@]} == 0)); then
  echo "[build] reused: t3-$version (3 archives in $out)"
  exit 0
fi

work="$cache/$version"
arm64_pid=""
arm64_started=false
cleanup() {
  [[ -z "$arm64_pid" ]] || kill "$arm64_pid" 2>/dev/null || true
  if $arm64_started; then
    ssh "${ssh_opts[@]}" "$arm64_host" "docker rm -f t3-runtime-build-$version-\$(hostname -s); rm -rf .cache/t3-runtime-build/$version" >/dev/null 2>&1 || true
  fi
  docker rm -f "t3-runtime-build-$version-$(hostname -s)" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

log "building ${missing[*]} for $version"
rm -rf "$work"
mkdir -p "$work/src"
git -C "$repo" archive --format=tar "$sha" -- . ':(exclude).repos' | tar -x -C "$work/src" ||
  fail "could not unpack $version from $repo"

local_keys=()
arm64=false
for key in "${missing[@]}"; do
  if [[ "$key" == linux-arm64 ]]; then arm64=true; else local_keys+=("$key"); fi
done

# linux-arm64 needs only the JS bundle from here, so engage starts as soon as it exists.
container "$version" bundle >&2 || fail "the JS bundle of $version did not build (log above)"

if $arm64; then
  arm64_started=true
  remote_arm64 "$sha" "$version" "$work/src" "$out" >"$work/arm64.log" 2>&1 &
  arm64_pid=$!
fi
if ((${#local_keys[@]})); then
  container "$version" "${local_keys[@]}" >&2 || fail "${local_keys[*]} of $version did not build (log above)"
  for key in "${local_keys[@]}"; do
    mv "$work/out/$(file "$key")" "$out/$(file "$key")" || fail "$key of $version left no archive"
  done
fi
if $arm64; then
  status=0
  wait "$arm64_pid" || status=$?
  arm64_pid=""
  sed 's/^/[engage] /' "$work/arm64.log" | tail -n 200 >&2
  ((status == 0)) || fail "linux-arm64 of $version did not build on $arm64_host (log above)"
fi

echo "[build] succeeded: t3-$version (${missing[*]} built, in $out)"
