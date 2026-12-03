#!/usr/bin/env bash
# Builds the t3 runtime archives for one commit, with no GitHub. Run it on omarchy:
#   build-runtime.sh setup       # once: installs the toolchain here and on the arm64 host
#   build-runtime.sh <commit>    # leaves t3-<commit12>-{linux-x64.tar.gz,win32-x64.zip,linux-arm64.tar.gz}
#                                # in $T3_RUNTIME_OUT (default ~/.cache/t3-runtime/archives)
# This machine builds linux-x64 and cross-builds win32-x64. Linux ARM64 builds only on an ARM64
# host, so the commit is pushed over ssh to $T3_RUNTIME_ARM64_HOST (default engage), which builds
# it there, and its archive is copied back. Both hosts build in their own checkout under
# ~/.cache/t3-runtime, never the live one, at idle priority. An archive already in the output
# directory is reused, so a commit builds at most once. The last line is
# "[runtime-build] succeeded|failed: ...".
set -euo pipefail

home="${T3_RUNTIME_HOME:-$HOME/.cache/t3-runtime}"
out="${T3_RUNTIME_OUT:-$home/archives}"
source_repo="${T3_RUNTIME_SOURCE:-$HOME/Projects/T3/t3code}"
arm64_host="${T3_RUNTIME_ARM64_HOST:-engage}"
# The arm64 host always uses the default home; ssh and scp paths are relative to its $HOME.
remote_home=.cache/t3-runtime
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=10)

step="starting"
reported=
say() { echo "[runtime-build] $*"; }
fail() {
  reported=1
  say "failed: $*"
  exit 1
}
trap 'rc=$?; ((rc == 0)) || [[ -n $reported ]] || say "failed: $step (exit $rc)"' EXIT

setup_host() {
  local rust_targets=("$(uname -m)-unknown-linux-gnu")
  if command -v pacman >/dev/null; then
    sudo pacman -S --needed --noconfirm git patchelf zip unzip mingw-w64-gcc
  elif command -v apt-get >/dev/null; then
    sudo apt-get install -y git patchelf libatomic1 zip unzip
  else
    fail "setup knows pacman and apt-get only"
  fi
  # mingw links the Windows resource monitor.
  [[ $(uname -m) == x86_64 ]] && rust_targets+=(x86_64-pc-windows-gnu)
  # A private rustup: distro Rust has no Windows target, and the host's own Rust stays untouched.
  export CARGO_HOME="$home/rust/cargo" RUSTUP_HOME="$home/rust/rustup"
  if [[ ! -x $CARGO_HOME/bin/rustup ]]; then
    curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs |
      sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable
  fi
  "$CARGO_HOME/bin/rustup" target add "${rust_targets[@]}"
  if ! find_vp >/dev/null; then
    curl -fsSL https://vite.plus | VP_HOME="$home/vite-plus" VP_NODE_MANAGER=no bash
  fi
  say "succeeded: $(hostname) is set up"
}

find_vp() {
  local dir
  for dir in "$HOME/.local/share/vite-plus/bin" "$HOME/.vite-plus/bin" "$home/vite-plus/bin"; do
    [[ -x $dir/vp ]] && echo "$dir" && return 0
  done
  return 1
}

# Puts rustup's cargo, Vite+ and the Node the checkout pins (engines.node) on PATH.
use_tools() {
  local vp_dir node_version node_path
  vp_dir="$(find_vp)" || fail "no Vite+ on $(hostname); run build-runtime.sh setup"
  export CARGO_HOME="$home/rust/cargo" RUSTUP_HOME="$home/rust/rustup"
  export CARGO_TARGET_DIR="$home/cargo-target" CI=true
  [[ -x $CARGO_HOME/bin/cargo ]] || fail "no Rust toolchain in $home/rust on $(hostname); run build-runtime.sh setup"
  export PATH="$CARGO_HOME/bin:$vp_dir:$PATH"
  node_version="$(sed -n 's/^ *"node": "\([0-9.]*\)".*/\1/p' package.json | head -n 1)"
  node_path="$(vp env exec --node "$node_version" node -p process.execPath | tail -n 1)"
  [[ -x $node_path ]] || fail "Vite+ could not provide Node $node_version"
  export PATH="$(dirname "$node_path"):$PATH"
}

# A sparse checkout of the commit (no .repos/), cleaned of everything but node_modules.
checkout() {
  local sha=$1 src="$home/src"
  if [[ ! -d $src/.git ]]; then
    git init -q "$src"
    git -C "$src" config core.sparseCheckout true
    printf '/*\n!/.repos/\n' >"$src/.git/info/sparse-checkout"
  fi
  if [[ -n ${2:-} ]]; then
    git -C "$src" fetch -q --no-tags "$2" "$sha"
  fi
  git -C "$src" checkout -q -f --detach "$sha"
  git -C "$src" clean -q -ffdx -e node_modules
  cd "$src"
}

# Builds one archive into $home/stage and smoke-tests it.
build_archive() {
  local platform=$1 arch=$2 rust_target=$3 exe_target=${4:-}
  local key="${platform/win/win32}-$arch" monitor="t3-resource-monitor" built
  [[ $platform == win ]] && monitor+=.exe
  local monitor_dir="$home/stage/monitor-$key"

  step="building the $key resource monitor"
  cargo build --locked --release --target "$rust_target" --manifest-path native/resource-monitor/Cargo.toml
  rm -rf "$monitor_dir"
  mkdir -p "$monitor_dir/$key"
  cp "$CARGO_TARGET_DIR/$rust_target/release/$monitor" "$monitor_dir/$key/$monitor"

  step="building the $key executable"
  node apps/server/scripts/cli.ts build-exe ${exe_target:+--target "$exe_target"}

  step="packing the $key archive"
  node scripts/build-cli-archive.ts --platform "$platform" --arch "$arch" --version "$ver" \
    --resource-monitor-dir "$monitor_dir" --output-dir "$home/stage"
  built="$home/stage/t3-$ver-$key.$([[ $platform == win ]] && echo zip || echo tar.gz)"

  step="checking the $key archive"
  if [[ $platform == win ]]; then
    # A Linux host cannot run t3.exe; check the layout install-runtime.ps1 unpacks.
    local entries
    entries="$(unzip -Z1 "$built")"
    for entry in t3.exe "resource-monitor/$key/$monitor" client/index.html; do
      grep -qxF "t3-$ver-$key/$entry" <<<"$entries" || fail "$built lacks $entry"
    done
  else
    node scripts/smoke-cli-archive.ts --archive "$built" \
      --expect-version "$(node -p 'require("./apps/server/package.json").version')"
  fi
}

# Runs on the arm64 host: the commit was pushed to its checkout and the web build to server-dist.
remote_build() {
  ver=${1:0:12}
  step="checking out $ver on $(hostname)"
  checkout "$1"
  cp -a "$home/server-dist" apps/server/dist
  use_tools
  step="installing dependencies on $(hostname)"
  vp install --filter=t3... --filter=@t3tools/scripts...
  build_archive linux arm64 aarch64-unknown-linux-gnu
  say "succeeded: $home/stage/t3-$ver-linux-arm64.tar.gz"
}

remote_init() {
  local src="$home/src"
  mkdir -p "$home/stage"
  rm -rf "$home/server-dist" "$home/stage"/t3-*
  if [[ ! -d $src/.git ]]; then
    git init -q "$src"
    git -C "$src" config core.sparseCheckout true
    printf '/*\n!/.repos/\n' >"$src/.git/info/sparse-checkout"
  fi
}

on_arm64_host() {
  # shellcheck disable=SC2029 # the arguments are meant to expand here
  ssh "${ssh_opts[@]}" "$arm64_host" "$@"
}

build() {
  local sha
  sha="$(git -C "$source_repo" rev-parse --verify --quiet "$1^{commit}")" ||
    fail "$1 is not a commit in $source_repo (git fetch first?)"
  ver=${sha:0:12}
  local files=("t3-$ver-linux-x64.tar.gz" "t3-$ver-win32-x64.zip" "t3-$ver-linux-arm64.tar.gz")
  local missing=() file
  for file in "${files[@]}"; do [[ -f $out/$file ]] || missing+=("$file"); done
  if ((${#missing[@]} == 0)); then
    say "succeeded: $ver was already built in $out"
    return
  fi

  mkdir -p "$home/stage" "$out"
  exec 9>"$home/lock"
  step="waiting for another build"
  flock 9
  rm -rf "$home/stage"/t3-*

  step="checking out $ver"
  checkout "$sha" "$source_repo"
  use_tools
  step="installing dependencies"
  vp install --filter=t3... --filter=@t3tools/web... --filter=@t3tools/scripts...
  step="building the server and web client"
  vp run --filter t3 build

  local arm64_pid=
  if [[ ! -f $out/${files[2]} ]]; then
    step="sending $ver to $arm64_host"
    on_arm64_host "bash -s -- remote-init" <"$script" >/dev/null
    GIT_SSH_COMMAND="ssh ${ssh_opts[*]}" git push -q --force "$arm64_host:$remote_home/src" "$sha:refs/t3-runtime/build"
    tar -C apps/server -cf - dist | on_arm64_host "mkdir -p $remote_home/server-dist && tar -C $remote_home/server-dist --strip-components=1 -xf -"
    on_arm64_host "nice -n 19 ionice -c 3 bash -s -- remote-build $sha" <"$script" \
      > >(sed "s/^/[$arm64_host] /") 2>&1 &
    arm64_pid=$!
  fi

  # Plain ifs: set -e does not apply inside a function called from an && or || list.
  if [[ ! -f $out/${files[0]} ]]; then
    build_archive linux x64 x86_64-unknown-linux-gnu
    mv "$home/stage/${files[0]}" "$out/"
  fi
  if [[ ! -f $out/${files[1]} ]]; then
    build_archive win x64 x86_64-pc-windows-gnu win-x64
    mv "$home/stage/${files[1]}" "$out/"
  fi

  if [[ -n $arm64_pid ]]; then
    step="building linux-arm64 on $arm64_host"
    wait "$arm64_pid"
    step="copying the linux-arm64 archive from $arm64_host"
    scp -q "${ssh_opts[@]}" "$arm64_host:$remote_home/stage/${files[2]}" "$home/stage/"
    mv "$home/stage/${files[2]}" "$out/"
    on_arm64_host "rm -f $remote_home/stage/${files[2]}"
  fi

  find "$out" -maxdepth 1 -name 't3-*' -mtime +14 -delete
  say "succeeded: ${files[*]} in $out"
}

case "${1:-}" in
  setup)
    script="$(readlink -f "${BASH_SOURCE[0]}")"
    step="setting up $(hostname)"
    setup_host
    step="setting up $arm64_host"
    on_arm64_host "bash -s -- setup-host" <"$script"
    ;;
  setup-host) setup_host ;;
  remote-init) remote_init ;;
  remote-build) remote_build "$2" ;;
  "" | -h | --help) sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *)
    script="$(readlink -f "${BASH_SOURCE[0]}")"
    if [[ -z ${T3_RUNTIME_LOW:-} ]]; then
      low=(nice -n 19)
      command -v ionice >/dev/null && low+=(ionice -c 3)
      T3_RUNTIME_LOW=1 exec "${low[@]}" bash "$script" "$@"
    fi
    build "$1"
    ;;
esac
