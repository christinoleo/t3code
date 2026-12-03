---
name: update-t3
description: Update, deploy, restart, pair or run Leo's T3 Code fork. Its full run updates the provider CLIs, merges upstream into the fork, builds that commit's archives on omarchy and installs them on every machine; it also covers adding a machine, pairing a browser, and the isolated dev stack over Tailscale. Use when Leo asks to update, deploy, rebuild, restart, or run T3 Code / t3code, to put it on a machine, to pair a browser with it, or to start its dev server.
---

# T3 Code from the fork

Leo runs his fork (`christinoleo/t3code`) instead of the installed release. Reply to him in Portuguese.

Machines never build T3 Code; omarchy builds a self-contained archive per machine type (`linux-x64`, `linux-arm64`, `win32-x64`) and pushes each to its machine over ssh. The archive carries its own Node and native modules. Both scripts run on omarchy:

- `build-runtime.sh [<commit>] [--out <dir>]` (default `origin/main` into `~/.t3/runtime-archives`) builds `linux-x64` and `win32-x64` there and has engage build `linux-arm64` over ssh, each in a Docker Ubuntu builder at idle priority, and reuses archives a commit already has. Its last line is `[build] succeeded|reused|failed: ...`.
- `deploy-runtime.sh [<commit>] [--archives <dir>]` copies each machine's archive with scp and runs `install-runtime.sh` (`.ps1` on Windows) there, omarchy last. The installer unpacks it under `~/.t3/fork-runtime/<commit12>` at idle priority, points `current` at it, restarts the service, goes back to the previous runtime on a failed `/health`, and deletes the others. The deploy prints `[deploy] <host>: succeeded|failed|unreachable: ...` per machine and exits non-zero when a reachable machine failed. A machine that is off falls behind until the next deploy. Started from inside `t3code.service` (by the server), it moves itself to a transient unit, so omarchy's own restart does not stop it.

With **Update automatically** on (Settings → Connections, off by default), omarchy's server does both on its own: every 5 minutes it fetches, and for each `origin/main` commit it has not tried it starts `auto-deploy.sh` in the transient unit `t3code-source-update`. That fast-forwards the checkout (it must be clean and on `main`; it never merges upstream or pushes), then builds and deploys. Each commit runs once; a failure, including systemd-run refusing to start the script, opens one chat and one `kind/build` task. The server runs the checkout's own `auto-deploy.sh` as it is at HEAD, so before turning **Update automatically** on, fast-forward the checkout to a `main` that has `auto-deploy.sh`. The log is `~/.t3/userdata/logs/source-update.log`, and the record of the last commit tried is `source-update-auto.json` beside it.

The **Update** button (Settings → Connections, and the sidebar pill) runs `scripts/self-update.sh` in the same unit: it fast-forwards the checkout, merges `upstream/main` and pushes the merge, then hands that HEAD to `auto-deploy.sh`. So a press means "merge upstream and deploy now", switch on or off. When upstream conflicts, it starts a "Merge upstream" chat instead; press Update again once that agent pushes.

**When an "Automatic update to <sha> failed" chat appears:** the machines that did not take the commit are on their previous runtime and keep working, and the commit is not tried again. The chat holds the error and the log tail, and the linked `kind/build` task is how the factory fixes it; the fix merges as a new commit, which the next automatic run deploys. To deploy by hand meanwhile, run `build-runtime.sh` and `deploy-runtime.sh` on omarchy (steps 2 and 3 below).

The machines are every machine on Leo's tailnet that runs T3 Code. Find them on each run instead of keeping a list:

```sh
tailscale status --json | jq -r '.Peer[] | select(.Online and (.OS == "linux" or .OS == "windows")) | "\(.HostName) \(.OS)"'
```

A peer counts when `ssh -o BatchMode=yes -o ConnectTimeout=5 <host>` works (`~/.ssh/config` holds the user, e.g. `ubuntu` on engage) and it has `~/.t3/fork-runtime` or the checkout `~/Projects/T3/t3code` (`%USERPROFILE%\...` on Windows). Skip the rest silently; the tailnet also holds phones, work machines and dead nodes. This machine counts too; check which one you are on with `hostname`.

## Setup

- **Linux service:** the systemd user unit `t3code.service` runs `~/.t3/fork-runtime/current/t3 serve --base-dir ~/.t3 --no-browser` with `EnvironmentFile=~/.t3/service.env` (`T3CODE_HOST=127.0.0.1`, `T3CODE_PORT=3773`). Linger is on. On omarchy and distilo the `ExecStart` sits in the drop-in `t3code.service.d/source.conf`, which also keeps `T3CODE_SOURCE_CHECKOUT` set.
- **Windows service:** the Scheduled Task "T3 Code" starts `~\.t3\service.cmd`, which runs `%USERPROFILE%\.t3\fork-runtime\current\t3.exe serve --base-dir %USERPROFILE%\.t3 --no-browser` on `127.0.0.1:3773` in a restart loop. `current` is a junction.
- **Real data:** `~/.t3/userdata`. Do not print `~/.t3/userdata/logs/*` wholesale: they contain pairing QR codes and tokens.
- **Tailnet:** `tailscale serve` maps the machine's tailnet name to `127.0.0.1:3773` (`tailscale serve status`).
- **Checkouts:** machines that have `~/Projects/T3/t3code` keep it for the skills (`node scripts/workflow-link.ts` links `workflow/skills` into each provider). omarchy's is also the one the server fetches, builds from and runs `auto-deploy.sh` from. The service never runs a checkout's `apps/server/dist`.
- **Remotes:** origin is the fork, where maestro workers merge. upstream is `pingdotgg/t3code`. Never push or open PRs upstream. Main is published, so upstream comes in by merge, never rebase. Push over SSH (`git push git@github.com:christinoleo/t3code.git main`): the `gh` token lacks the `workflow` scope, so an HTTPS push of a merge that touches `.github/workflows` is refused.
- **No GitHub Actions run on the fork.** Upstream's workflows are disabled on GitHub, since they expect upstream's runners and secrets; don't re-enable them. An upstream merge can add a new workflow, which starts enabled: after a merge, `gh workflow list -R christinoleo/t3code` and `gh workflow disable` any that is active.
- **The release's own updater is out of the loop.** `t3 update` and `~/.t3/runtime/versions/*` are not used.
- **`vp` (Vite+) is not on PATH by default.** Prefix commands with `. ~/.config/vite-plus/env &&`.

## Update everything

When Leo asks to update T3, do this whole run on every machine without asking; each step says when to stop.

### 1. Merge upstream on this machine

`~/Projects/T3/t3code` here must be on `main` with no uncommitted changes (`git status --short --untracked-files=no`). If it has changes, stop and show them to Leo. Never stash or discard them.

```sh
git pull --ff-only origin main
git fetch upstream && git merge upstream/main
```

Resolve conflicts so both sides' intent survives, run `vp run check:changed` if anything conflicted, and push over SSH. If upstream brought nothing and every machine already runs `origin/main`, skip to step 2 and install nothing in step 3.

### 2. Build, and update the provider CLIs meanwhile

Start `build-runtime.sh` on omarchy in the background (about 20 minutes). Meanwhile run [update-providers.sh](update-providers.sh) on every Linux machine at the same time:

```sh
ssh <linux-host> 'bash -l -s' < update-providers.sh
```

It picks the right updater per tool (`mise upgrade`, `claude update`, `grok update`, `opencode upgrade`). On Windows run `claude update` and `mise upgrade`. Report `FAILED:` lines, but carry on.

A failed build means no machine gets that commit: show Leo the tail of its log and stop.

### 3. Install on every machine

On omarchy, run `deploy-runtime.sh <commit>`. A machine reported `failed` after a failed `/health` is back on its previous runtime and keeps working; show Leo the reason. Then refresh the skills where a checkout exists:

```sh
ssh <host> 'cd ~/Projects/T3/t3code && git pull -q --ff-only origin main && . ~/.config/vite-plus/env && node scripts/workflow-link.ts'
```

The copy is rate-limited (`T3_DEPLOY_SCP_LIMIT`, Kbit/s, default 2 MB/s) and unpacks at idle priority, so a host serving production (engage) is not starved. Keep it that way.

### 4. Report

- each provider's old and new version, per machine;
- the commit each machine runs (`readlink ~/.t3/fork-runtime/current`), and whether upstream brought anything new;
- anything that failed.

## Put T3 Code on a machine, or move one off the source build

A machine still on the source build has an `ExecStart` (or `service.cmd` line) that runs `apps/server/dist/bin.mjs`.

Linux: write `~/.t3/service.env` and the unit, then install. Remove whatever held the port or the tailnet name before (on engage that was claude-mux).

```ini
# ~/.config/systemd/user/t3code.service
[Service]
EnvironmentFile=%h/.t3/service.env
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/.t3/fork-runtime/current/t3 serve --base-dir %h/.t3 --no-browser
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

Put every directory holding a provider CLI in `PATH`. On a host that also serves production, add `Nice=10`, `IOSchedulingClass=best-effort`, `IOSchedulingPriority=7` and a `MemoryHigh=`. Then `systemctl --user daemon-reload && systemctl --user enable t3code`, `loginctl enable-linger`, `mkdir -p ~/.t3/fork-runtime` (so the deploy counts the machine), run `deploy-runtime.sh` on omarchy, and `sudo tailscale serve --bg --https=443 http://127.0.0.1:3773` (or another `--https` port if 443 is taken on the tailnet).

Windows: in `~\.t3\service.cmd`, replace the `node ...\bin.mjs` command with `"%USERPROFILE%\.t3\fork-runtime\current\t3.exe"` and the same arguments, then run `deploy-runtime.sh` on omarchy.

## Pair a new browser with the service

```sh
~/.t3/fork-runtime/current/t3 pair --base-dir ~/.t3 --tailscale --ttl 30m --label "<device>"
```

Add `--tailscale-serve-port <port>` where the machine is served on a port other than 443 (engage: 3456, since 443 serves its production site).

Give Leo the `Pairing URL` line. Do not open it yourself; a token is consumed on first use.

## Dev stack (hot reload, isolated data, over Tailscale)

`~/Projects/T3/t3code` is the main checkout, not a linked worktree. Because of that, plain `vp run dev` falls back to the REAL `~/.t3` and runs a second server on Leo's live database. Always pass `--home-dir`.

```sh
. ~/.config/vite-plus/env
cd ~/Projects/T3/t3code
vp i
# Refresh the isolated copy of real data (dev must be stopped). Reads ~/.t3 read-only.
vp run migrate-dev-db --base-dir /home/christinoleo/Projects/T3/t3code/.t3
# Start in the background from your own shell; stop it with the harness's task stop.
vp run dev --share --home-dir /home/christinoleo/Projects/T3/t3code/.t3
```

- Confirm the `[dev-runner]` line shows `baseDir=/home/christinoleo/Projects/T3/t3code/.t3`. If it shows `~/.t3`, stop the dev stack immediately.
- Wait for the `pairingUrl:` line and give that URL to Leo. The dev web port is 5733 and the server is on 13773, shared at port 5733 of this machine's tailnet name.
- Changes reach the service only through main: push, then `build-runtime.sh` and `deploy-runtime.sh` on omarchy.
