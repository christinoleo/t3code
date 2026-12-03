import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  IssueTrackerKind,
  IssueUnavailableError,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceUpdateService from "./SourceUpdateService.ts";

const CHECKOUT = "/src/t3code";
const projectId = ProjectId.make("source-project");
const threadId = ThreadId.make("merge-thread");

const output = (stdout: string, code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: code as ProcessRunner.ProcessRunOutput["code"],
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const claude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const makeService = (
  options: {
    readonly env?: Record<string, string>;
    readonly unitActive?: boolean;
    readonly systemd?: boolean;
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly upstreamConflicts?: boolean;
    readonly autoSourceUpdate?: boolean;
    readonly noTracker?: boolean;
    /** systemd-run refuses the automatic run's unit, as when the checkout lacks the script. */
    readonly launchFails?: boolean;
    /** Every fetch waits on this, so a test can hold one in flight. */
    readonly fetchGate?: Deferred.Deferred<void>;
  } = {},
) => {
  const env = options.env ?? { T3CODE_SOURCE_CHECKOUT: CHECKOUT };
  const calls: Array<ReadonlyArray<string>> = [];
  const launches: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const bootstraps: Array<ProjectService.ProjectBootstrapInput> = [];
  const created: Array<{
    readonly title: string;
    readonly body: string;
    readonly labels: ReadonlyArray<string>;
  }> = [];
  const links: Array<ThreadIssueService.LinkThreadIssueInput> = [];
  const fetchStarted = Deferred.makeUnsafe<void>();
  const layer = SourceUpdateService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: (input) => {
            calls.push([input.command, ...input.args]);
            const args = input.args.join(" ");
            if (input.command === "systemd-run" && args === "--version") {
              return Effect.succeed(output("", options.systemd === false ? 1 : 0));
            }
            if (input.command === "systemctl" && args.includes("show")) {
              return Effect.succeed(output("Version=256\n", options.systemd === false ? 1 : 0));
            }
            if (input.command === "systemctl" && args.includes("is-active")) {
              return Effect.succeed(
                options.unitActive === true ? output("active\n") : output("inactive\n", 3),
              );
            }
            if (
              options.launchFails === true &&
              input.command === "systemd-run" &&
              input.args.includes("--unit")
            ) {
              return Effect.succeed({
                ...output("", 1),
                stderr: "Failed to find executable /src/t3code/auto-deploy.sh: No such file\n",
              });
            }
            if (input.command === "systemctl" || input.command === "systemd-run") {
              return Effect.succeed(output(""));
            }
            if (args.includes(" fetch ")) {
              return Deferred.succeed(fetchStarted, undefined).pipe(
                Effect.andThen(options.fetchGate ? Deferred.await(options.fetchGate) : Effect.void),
                Effect.as(output("")),
              );
            }
            if (args.includes("merge-tree")) {
              return Effect.succeed(output("tree\n", options.upstreamConflicts === true ? 1 : 0));
            }
            if (args.includes("rev-parse --verify --quiet origin/main^{commit}")) {
              return Effect.succeed(output("def5678\n"));
            }
            if (args.includes("built0..def5678")) return Effect.succeed(output("3\n"));
            if (args.includes("log -1")) return Effect.succeed(output("abc1234\0Add a thing\n"));
            if (args.includes("HEAD..origin/main")) return Effect.succeed(output("3\n"));
            if (args.includes("HEAD..upstream/main")) return Effect.succeed(output("", 128));
            if (args.includes("rev-parse HEAD")) return Effect.succeed(output("built0\n"));
            if (args.includes("built0..HEAD")) return Effect.succeed(output("2\n"));
            return Effect.succeed(output(""));
          },
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(options.providers ?? [claude]),
        }),
        Layer.mock(ProjectService.ProjectService)({
          bootstrap: (input) => {
            bootstraps.push(input);
            return Effect.succeed({
              created: true,
              project: {
                id: projectId,
                title: "t3code",
                workspaceRoot: input.workspaceRoot,
                repositoryIdentity: null,
                faviconPath: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
                deletedAt: null,
                defaultModelSelection: null,
              },
            });
          },
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          launch: (input) => {
            launches.push(input);
            return Effect.succeed({ threadId, resumed: false } as ThreadLaunch.ThreadLaunchResult);
          },
        }),
        Layer.mock(IssueService.IssueService)({
          projectScope: (id) =>
            options.noTracker === true
              ? Effect.fail(new IssueUnavailableError({ reason: "tracker-unsupported" }))
              : Effect.succeed({
                  projectId: id,
                  tracker: IssueTrackerKind.make("t3"),
                  host: "t3",
                  scope: id,
                }),
          create: (input) => {
            created.push(input);
            return Effect.succeed({ key: "30", displayKey: "T3-30", url: "t3://tasks/30" });
          },
        }),
        Layer.mock(ThreadIssueService.ThreadIssueService)({
          link: (input) => {
            links.push(input);
            return Effect.succeed({ alreadyLinked: false });
          },
        }),
        ServerSettings.layerTest({ autoSourceUpdate: options.autoSourceUpdate ?? false }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-source-update-" }),
        Layer.fresh(SqlitePersistence.layerMemory),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { calls, launches, bootstraps, created, links, fetchStarted, layer };
};

const scriptStarts = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter((call) => call[0] === "systemd-run" && call.includes("--unit"));

const insertRunningTurn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES ('run-1', 'thread-1', 1, 'claudeAgent', 'running', '2026-01-01T00:00:00Z', '{}')
  `;
});

const fetchCalls = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
  calls.filter((call) => call.includes("fetch")).length;

describe("SourceUpdateService", () => {
  it("reads the logged run and only its own outcome", () => {
    assert.deepEqual(
      SourceUpdateService.parseSourceUpdateLog(
        [
          "[source-update] started run-1",
          "Already up to date.",
          "[source-update] succeeded run-1 2026-01-02T00:00:00Z Updated to abc1234 Add a thing",
          "",
        ].join("\n"),
      ),
      {
        lastRunId: "run-1",
        lastResult: {
          runId: "run-1",
          outcome: "succeeded",
          finishedAt: "2026-01-02T00:00:00.000Z",
          message: "Updated to abc1234 Add a thing",
        },
        lastRunTarget: null,
        lastRunMachines: [],
      },
    );
    assert.deepEqual(SourceUpdateService.parseSourceUpdateLog("[source-update] started run-2\n"), {
      lastRunId: "run-2",
      lastResult: null,
      lastRunTarget: null,
      lastRunMachines: [],
    });
    // The format before run ids, still in the log of a server that just updated to this one.
    assert.deepEqual(
      SourceUpdateService.parseSourceUpdateLog(
        "[source-update] succeeded 2026-01-02T00:00:00Z Updated to abc1234 Add a thing\n",
      ),
      { lastRunId: null, lastResult: null, lastRunTarget: null, lastRunMachines: [] },
    );
  });

  it("reads the commit and each machine of the last automatic run only", () => {
    const parsed = SourceUpdateService.parseSourceUpdateLog(
      [
        "[source-update] started run-1",
        "[source-update] target aaa111",
        "[deploy] omarchy: succeeded: aaa111 (linux-x64)",
        "[source-update] started run-2",
        "[source-update] target def5678",
        "[build] succeeded: t3-def5678",
        "[deploy] t3-def5678 from /home/leo/.t3/runtime-archives",
        "[deploy] engage: unreachable: skipped",
        "[deploy] distilo-1: failed: def5678 did not answer /health in 120s; back on aaa111",
        "[deploy] omarchy: succeeded: def5678 (linux-x64)",
        "[deploy] failed: 1 machine(s) did not take t3-def5678",
        "[source-update] failed run-2 2026-01-02T00:00:00Z def5678 did not install on distilo-1.",
      ].join("\n"),
    );
    assert.equal(parsed.lastRunTarget, "def5678");
    assert.deepEqual(parsed.lastRunMachines, [
      { host: "engage", outcome: "unreachable", detail: "skipped" },
      {
        host: "distilo-1",
        outcome: "failed",
        detail: "def5678 did not answer /health in 120s; back on aaa111",
      },
      { host: "omarchy", outcome: "succeeded", detail: "def5678 (linux-x64)" },
    ]);
  });

  it.each([
    ["/home/leo/.t3/fork-runtime/8a51d6ee1283/t3", "8a51d6ee1283"],
    ["/home/leo/.t3/fork-runtime/current/t3", null],
    ["/usr/lib/node/8a51d6ee1283/node", null],
  ])("reads the runtime commit of %s: %s", (executable, commit) => {
    assert.equal(SourceUpdateService.runtimeCommitOf(executable), commit);
  });

  it.each([
    ["0::/user.slice/user-1000.slice/user@1000.service/app.slice/t3code.service", true],
    ["0::/user.slice/user-1000.slice/user@1000.service/app.slice/t3code-dev.service", false],
    ["0::/user.slice/user-1000.slice/session-2.scope", false],
  ])("finds the unit in %s: %s", (cgroup, inside) => {
    assert.equal(SourceUpdateService.runsInSystemdUnit(cgroup, "t3code"), inside);
  });

  it.effect("is unavailable without a source checkout", () => {
    const { layer } = makeService({ env: {} });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      const error = yield* Effect.flip(service.status);
      assert.equal(error.reason, "unavailable");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "reports HEAD, how far each remote and the running build lag it, null for a missing remote",
    () => {
      const { layer } = makeService();
      return Effect.gen(function* () {
        const service = yield* SourceUpdateService.SourceUpdateService;
        const status = yield* service.status;
        assert.deepEqual(status.head, { sha: "abc1234", subject: "Add a thing" });
        assert.equal(status.behindOrigin, 3);
        assert.isNull(status.upstreamAhead);
        assert.equal(status.unbuiltCommits, 2);
        assert.isFalse(status.updateRunning);
        assert.isNull(status.lastRunId);
        assert.isNull(status.lastResult);
        assert.isNull(status.updateUnavailableReason);
        assert.isNull(status.pullUpstreamUnavailableReason);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("answers status without waiting on the remote fetch, and runs one at a time", () => {
    const fetchGate = Deferred.makeUnsafe<void>();
    const { layer, calls, fetchStarted } = makeService({ fetchGate });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.status;
      yield* Deferred.await(fetchStarted);
      yield* service.status;
      assert.equal(fetchCalls(calls), 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not fetch while an update runs", () => {
    const { layer, calls } = makeService({ unitActive: true });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      const status = yield* service.status;
      assert.isTrue(status.updateRunning);
      assert.equal(fetchCalls(calls), 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses to update while a turn runs unless forced", () => {
    const { layer, calls } = makeService();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run-1', 'thread-1', 1, 'claudeAgent', 'running', '2026-01-01T00:00:00Z', '{}')
      `;
      const service = yield* SourceUpdateService.SourceUpdateService;
      const error = yield* Effect.flip(service.update({}));
      assert.equal(error.reason, "turns-running");
      assert.isFalse(calls.some((call) => call[0] === "systemd-run" && call.includes("--unit")));

      const result = yield* service.update({ force: true });
      assert.isTrue("runId" in result);
      const runId = "runId" in result ? result.runId : "";
      const startedAt = calls.findIndex(
        (call) => call[0] === "systemd-run" && call.includes("--unit"),
      );
      const started = calls[startedAt];
      assert.isDefined(started);
      // Upstream merged cleanly against what the script will fast-forward to, so the script runs.
      const checkedAt = calls.findIndex(
        (call) =>
          call.join(" ") === `git -C ${CHECKOUT} merge-tree --write-tree origin/main upstream/main`,
      );
      assert.isTrue(checkedAt !== -1 && checkedAt < startedAt);
      assert.isTrue(calls.slice(0, checkedAt).some((call) => call.includes("fetch")));
      assert.include(started, "t3code-source-update");
      assert.include(started, `--setenv=T3CODE_SOURCE_UPDATE_RUN_ID=${runId}`);
      assert.include(started, "RuntimeMaxSec=1800");
      assert.isTrue(
        started?.some((arg) => arg.startsWith("--setenv=T3CODE_SOURCE_UPDATE_SERVICE=")),
      );
      assert.equal(started?.at(-1), `${CHECKOUT}/scripts/self-update.sh`);
    }).pipe(Effect.provide(layer));
  });

  it.effect("runs a configured update command with its arguments", () => {
    const { layer, calls } = makeService({
      env: {
        T3CODE_SOURCE_CHECKOUT: CHECKOUT,
        T3CODE_SOURCE_UPDATE_COMMAND: `"/opt/my tools/update.sh" --fast`,
      },
    });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.update({});
      const started = calls.find((call) => call[0] === "systemd-run" && call.includes("--unit"));
      assert.deepEqual(started?.slice(-2), ["/opt/my tools/update.sh", "--fast"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("offers no Update without systemd and refuses to start one", () => {
    const { layer, calls } = makeService({ systemd: false });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      const status = yield* service.status;
      assert.isNotNull(status.updateUnavailableReason);
      const error = yield* Effect.flip(service.update({}));
      assert.equal(error.reason, "unavailable");
      assert.isFalse(calls.some((call) => call.includes("--unit")));
    }).pipe(Effect.provide(layer));
  });

  it.effect("cancels a running update by stopping its unit", () => {
    const { layer, calls } = makeService({ unitActive: true });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.cancel;
      assert.isTrue(
        calls.some((call) => call.join(" ") === "systemctl --user stop t3code-source-update"),
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports the run in the log and its outcome", () => {
    const { layer } = makeService();
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(config.logsDir, { recursive: true });
      yield* fs.writeFileString(
        `${config.logsDir}/source-update.log`,
        "[source-update] started run-7\n[source-update] failed run-7 2026-01-02T00:00:00Z Broke\n",
      );
      const service = yield* SourceUpdateService.SourceUpdateService;
      const status = yield* service.status;
      assert.equal(status.lastRunId, "run-7");
      assert.equal(status.lastResult?.outcome, "failed");
      assert.equal(status.lastResult?.message, "Broke");
    }).pipe(Effect.provide(layer));
  });

  it.effect("hands conflicting upstream to a Claude thread instead of running the script", () => {
    const { layer, calls, launches, bootstraps } = makeService({ upstreamConflicts: true });
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Nothing restarts, so a running turn does not block it.
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run-1', 'thread-1', 1, 'claudeAgent', 'running', '2026-01-01T00:00:00Z', '{}')
      `;
      const service = yield* SourceUpdateService.SourceUpdateService;
      const result = yield* service.update({});
      assert.deepEqual(result, { upstreamConflict: { projectId, threadId } });
      assert.isFalse(calls.some((call) => call[0] === "systemd-run" && call.includes("--unit")));
      assert.equal(bootstraps[0]?.workspaceRoot, CHECKOUT);
      assert.equal(launches.length, 1);
      assert.equal(launches[0]?.projectId, projectId);
      assert.equal(launches[0]?.modelSelection.instanceId, "claudeAgent");
      assert.equal(launches[0]?.initialMessage?.text, SourceUpdateService.PULL_UPSTREAM_PROMPT);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses conflicting upstream without a working Claude provider", () => {
    const { layer, calls, launches } = makeService({
      upstreamConflicts: true,
      providers: [{ ...claude, installed: false }],
    });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      const status = yield* service.status;
      assert.equal(
        status.pullUpstreamUnavailableReason,
        "Claude Code is not installed on this server.",
      );
      const error = yield* Effect.flip(service.update({}));
      assert.equal(error.reason, "unavailable");
      assert.equal(launches.length, 0);
      assert.isFalse(calls.some((call) => call[0] === "systemd-run" && call.includes("--unit")));
    }).pipe(Effect.provide(layer));
  });

  it.effect("fetches on every automatic check, even right after another fetch", () => {
    const { layer, calls } = makeService({ autoSourceUpdate: true });
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.autoUpdate;
      const before = fetchCalls(calls);
      yield* service.autoUpdate;
      assert.isAbove(fetchCalls(calls), before);
    }).pipe(Effect.provide(layer));
  });

  it.effect("updates nothing automatically while the switch is off", () => {
    const { layer, calls } = makeService();
    return Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.autoUpdate;
      assert.equal(fetchCalls(calls), 0);
      assert.deepEqual(scriptStarts(calls), []);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "builds and deploys a new origin/main once, while turns run, leaving upstream alone",
    () => {
      const { layer, calls, launches } = makeService({
        autoSourceUpdate: true,
        upstreamConflicts: true,
      });
      return Effect.gen(function* () {
        yield* insertRunningTurn;
        const service = yield* SourceUpdateService.SourceUpdateService;
        yield* service.autoUpdate;
        yield* service.autoUpdate;
        const starts = scriptStarts(calls);
        assert.equal(starts.length, 1);
        assert.includeMembers(
          [...(starts[0] ?? [])],
          ["--setenv=T3CODE_SOURCE_UPDATE_TARGET=def5678", "RuntimeMaxSec=7200"],
        );
        assert.equal(starts[0]?.at(-1), `${CHECKOUT}/workflow/skills/ak/update-t3/auto-deploy.sh`);
        assert.isFalse(calls.some((call) => call.includes("merge-tree")));
        assert.equal(launches.length, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  const failAutomaticRun = (calls: ReadonlyArray<ReadonlyArray<string>>) =>
    Effect.gen(function* () {
      const service = yield* SourceUpdateService.SourceUpdateService;
      yield* service.autoUpdate;
      const runId = scriptStarts(calls)[0]
        ?.find((arg) => arg.startsWith("--setenv=T3CODE_SOURCE_UPDATE_RUN_ID="))
        ?.split("=")[2];
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        `${config.logsDir}/source-update.log`,
        `[source-update] started ${runId}\nerror TS2322 in server.ts\n[build] failed: the JS bundle of def5678 did not build (log above)\n[source-update] failed ${runId} 2026-01-02T00:00:00Z Building def5678 failed: the JS bundle of def5678 did not build (log above)\n`,
      );
      yield* service.autoUpdate;
      yield* service.autoUpdate;
    });

  it.effect("reports a failed automatic run once, with a task and a chat linked to it", () => {
    const { layer, calls, created, launches, links } = makeService({ autoSourceUpdate: true });
    return Effect.gen(function* () {
      yield* failAutomaticRun(calls);

      assert.equal(scriptStarts(calls).length, 1);
      assert.equal(created.length, 1);
      assert.equal(created[0]?.title, "Automatic update to def5678 failed");
      assert.deepEqual(created[0]?.labels, ["kind/build"]);
      assert.include(
        created[0]?.body,
        "Building def5678 failed: the JS bundle of def5678 did not build (log above)",
      );
      assert.include(created[0]?.body, "error TS2322 in server.ts");
      assert.equal(launches.length, 1);
      assert.equal(launches[0]?.title, "Automatic update to def5678 failed");
      assert.include(launches[0]?.initialMessage?.text, "T3-30 (t3://tasks/30)");
      assert.include(launches[0]?.initialMessage?.text, "error TS2322 in server.ts");
      assert.deepEqual(
        links.map((link) => [link.threadId, link.displayKey]),
        [[threadId, "T3-30"]],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("still opens the failure chat when the project has no issue tracker", () => {
    const { layer, calls, created, launches, links } = makeService({
      autoSourceUpdate: true,
      noTracker: true,
    });
    return Effect.gen(function* () {
      yield* failAutomaticRun(calls);
      assert.equal(created.length, 0);
      assert.equal(launches.length, 1);
      assert.include(launches[0]?.initialMessage?.text, "No task could be filed");
      assert.include(launches[0]?.initialMessage?.text, "error TS2322 in server.ts");
      assert.deepEqual(links, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "reports an automatic run systemd-run refuses once, and does not launch it again",
    () => {
      const { layer, calls, created, launches } = makeService({
        autoSourceUpdate: true,
        launchFails: true,
      });
      return Effect.gen(function* () {
        yield* failAutomaticRun(calls);
        assert.equal(scriptStarts(calls).length, 1);
        assert.equal(created.length, 1);
        assert.equal(launches.length, 1);
        assert.include(
          launches[0]?.initialMessage?.text,
          "Could not start auto-deploy.sh: Failed to find executable /src/t3code/auto-deploy.sh",
        );
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const attempt = yield* fs.readFileString(`${config.logsDir}/source-update-auto.json`);
        assert.include(attempt, '"commit":"def5678"');
      }).pipe(Effect.provide(layer));
    },
  );
});
