import type { ServerSourceUpdateResult } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";

import * as ServerConfig from "../config.ts";
import { ACTIVE_RUN_STATUSES } from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  SOURCE_CHECKOUT_ENV,
  SOURCE_UPDATE_SERVICE_ENV,
  sourceCheckoutConfig,
  sourceUpdateCommandConfig,
  sourceUpdateServiceConfig,
} from "./sourceCheckout.ts";

const UPDATE_UNIT = "t3code-source-update";
// Bounds a run, restart wait included; clients give up on a run that outlives it.
const SOURCE_UPDATE_MAX_RUNTIME = Duration.minutes(30);

// No tty: a credential prompt would hang until the timeout, so git must fail instead.
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", LANGUAGE: "C" };

const STARTED_LINE = /^\[source-update\] started (\S+)$/;
const RESULT_LINE = /^\[source-update\] (succeeded|failed) (\S+) (\S+)(?: (.*))?$/;

/** The run `scripts/self-update.sh` last logged, and its outcome once it wrote one. */
export const parseSourceUpdateLog = (
  log: string,
): { readonly lastRunId: string | null; readonly lastResult: ServerSourceUpdateResult | null } => {
  let lastRunId: string | null = null;
  let lastResult: ServerSourceUpdateResult | null = null;
  for (const line of log.split("\n")) {
    const trimmed = line.trim();
    const started = STARTED_LINE.exec(trimmed);
    if (started !== null) {
      lastRunId = started[1]!;
      lastResult = null;
      continue;
    }
    const match = RESULT_LINE.exec(trimmed);
    if (match === null || match[2] !== lastRunId) continue;
    const finishedAt = DateTime.make(match[3]!);
    if (Option.isNone(finishedAt)) continue;
    lastResult = {
      runId: match[2],
      outcome: match[1] as ServerSourceUpdateResult["outcome"],
      finishedAt: DateTime.formatIso(finishedAt.value),
      message: match[4]?.trim() ?? "",
    };
  }
  return { lastRunId, lastResult };
};

/** Whether `/proc/self/cgroup` puts this process inside the systemd unit `service`. */
export const runsInSystemdUnit = (cgroup: string, service: string): boolean =>
  service.length > 0 &&
  cgroup.split("\n").some((line) => line.split("/").includes(`${service}.service`));

export type SourceUpdateLaunch =
  | { readonly _tag: "started" }
  | { readonly _tag: "already-running" }
  | { readonly _tag: "failed"; readonly detail: string };

/**
 * Runs `scripts/self-update.sh` for the checkout this server was built from, in a transient
 * systemd unit outside the server's cgroup so the service restart does not kill it.
 * None when the server runs from no source checkout.
 */
export const makeSourceUpdateRun = Effect.gen(function* () {
  const checkoutOption = yield* sourceCheckoutConfig;
  if (Option.isNone(checkoutOption)) return Option.none();
  const updateCommandOption = yield* sourceUpdateCommandConfig;
  const serviceName = yield* sourceUpdateServiceConfig;
  const config = yield* ServerConfig.ServerConfig;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;

  // Projects match on the resolved path, so a trailing slash or a symlink must not differ.
  const checkout = yield* fs
    .realPath(checkoutOption.value)
    .pipe(Effect.orElseSucceed(() => checkoutOption.value));
  const [updateProgram = path.join(checkout, "scripts", "self-update.sh"), ...updateArgs] =
    Option.match(updateCommandOption, { onNone: () => [], onSome: tokenizeCliArgs });
  const logPath = path.join(config.logsDir, "source-update.log");
  // A dev stack opts in without running inside the unit; it must never restart that unit.
  const restartService = yield* fs.readFileString("/proc/self/cgroup").pipe(
    Effect.map((cgroup) => (runsInSystemdUnit(cgroup, serviceName) ? serviceName : "")),
    Effect.orElseSucceed(() => ""),
  );
  const probeHost =
    config.host === undefined || ["", "0.0.0.0", "::", "[::]"].includes(config.host)
      ? "127.0.0.1"
      : config.host;

  const git = (args: ReadonlyArray<string>, timeout: Duration.Input = "30 seconds") =>
    runner.run({ command: "git", args: ["-C", checkout, ...args], env: GIT_ENV, timeout });

  // Update builds HEAD right before it restarts the server, so HEAD at startup is what runs.
  const builtHead = yield* git(["rev-parse", "HEAD"]).pipe(
    Effect.map((output) => (output.code === 0 ? output.stdout.trim() : null)),
    Effect.orElseSucceed(() => null),
  );

  const systemdUnavailableReason = yield* Effect.cached(
    Effect.gen(function* () {
      const probes = yield* Effect.all(
        [
          runner.run({ command: "systemd-run", args: ["--version"] }),
          runner.run({ command: "systemctl", args: ["--user", "show", "--property=Version"] }),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.option);
      return Option.exists(probes, ([run, ctl]) => run.code === 0 && ctl.code === 0)
        ? null
        : "Update needs systemd-run and a systemd user manager (systemctl --user) on this server.";
    }),
  );

  const updateRunning = runner
    .run({ command: "systemctl", args: ["--user", "is-active", UPDATE_UNIT] })
    .pipe(
      Effect.map((output) =>
        ["active", "activating", "reloading", "deactivating"].includes(output.stdout.trim()),
      ),
      Effect.orElseSucceed(() => false),
    );

  const log = fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));

  const hasActiveRun = sql<{ readonly active: number }>`
    SELECT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE status IN ${sql.in(ACTIVE_RUN_STATUSES)}
    ) AS active
  `.pipe(Effect.map((rows) => rows[0]?.active === 1));

  const launch = Effect.fn("SourceUpdateRun.launch")(function* (run: {
    readonly runId: string;
    readonly upstream: "merge" | "leave";
  }) {
    const made = yield* fs.makeDirectory(config.logsDir, { recursive: true }).pipe(Effect.result);
    if (made._tag === "Failure") {
      return { _tag: "failed", detail: `Could not create ${config.logsDir}.` } as const;
    }
    const output = yield* runner
      .run({
        command: "systemd-run",
        args: [
          "--user",
          "--unit",
          UPDATE_UNIT,
          "--collect",
          "--quiet",
          `--working-directory=${checkout}`,
          `--setenv=${SOURCE_CHECKOUT_ENV}=${checkout}`,
          `--setenv=${SOURCE_UPDATE_SERVICE_ENV}=${restartService}`,
          `--setenv=T3CODE_SOURCE_UPDATE_RUN_ID=${run.runId}`,
          `--setenv=T3CODE_SOURCE_UPDATE_HOST=${probeHost}`,
          `--setenv=T3CODE_SOURCE_UPDATE_PORT=${String(config.port)}`,
          ...(run.upstream === "merge" ? [] : ["--setenv=T3CODE_SOURCE_UPDATE_UPSTREAM=0"]),
          "-p",
          `RuntimeMaxSec=${String(Duration.toSeconds(SOURCE_UPDATE_MAX_RUNTIME))}`,
          // stderr inherits this descriptor; a second one on the file would overwrite it.
          "-p",
          `StandardOutput=truncate:${logPath}`,
          updateProgram,
          ...updateArgs,
        ],
      })
      .pipe(Effect.result);
    if (output._tag === "Failure") {
      return { _tag: "failed", detail: "Could not start the update." } as const;
    }
    if (output.success.code === 0) return { _tag: "started" } as const;
    // Another request started the unit between a caller's check and this launch.
    if (output.success.stderr.includes("already")) return { _tag: "already-running" } as const;
    return {
      _tag: "failed",
      detail: `Could not start the update: ${output.success.stderr.trim() || `systemd-run exited with ${String(output.success.code)}`}`,
    } as const;
  });

  const stop = runner.run({
    command: "systemctl",
    args: ["--user", "stop", UPDATE_UNIT],
    timeout: "2 minutes",
  });

  return Option.some({
    checkout,
    builtHead,
    git,
    systemdUnavailableReason,
    updateRunning,
    log,
    hasActiveRun,
    launch,
    stop,
  });
});

export type SourceUpdateRun =
  Effect.Success<typeof makeSourceUpdateRun> extends Option.Option<infer A> ? A : never;
