import * as NodeOS from "node:os";

import {
  CommandId,
  factoryProjectSettingsOf,
  ProjectId,
  ServerSourceUpdateError,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import { ServerConfig } from "../config.ts";
import { readFeedbackReports } from "../feedback/FeedbackList.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import { sourceCheckoutConfig } from "../sourceUpdate/sourceCheckout.ts";
import {
  makeSourceUpdateRun,
  parseSourceUpdateLog,
  type SourceUpdateRun,
} from "../sourceUpdate/sourceUpdateRun.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { BuiltInWorkflows } from "../workflows/builtIn.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { machines, settleLinked, stopOrphan } from "./FactoryPlacement.ts";
import { enabledProjects } from "./FactorySettings.ts";
import { MAIN, makeFactoryWorkflows, type Redeploy } from "./factoryWorkflow.ts";
import { runMergedCheck } from "./mergedCheck.ts";
import { ciOnMain } from "./intake/ciOnMain.ts";
import { externalIssues } from "./intake/externalIssues.ts";
import { posthogErrors } from "./intake/posthogErrors.ts";
import { t3Feedback } from "./intake/t3Feedback.ts";

const OWN_CODE = ["apps/server/src/factory/", "apps/server/src/workflows/", "workflow/skills/"];
const LOG_TAIL_LINES = 30;

export const redeployFrom = (source: SourceUpdateRun): Redeploy => ({
  behind: Effect.gen(function* () {
    if (source.builtHead === null) return false;
    const git = (args: ReadonlyArray<string>) =>
      source.git(args, "1 minute").pipe(
        Effect.filterOrFail(
          (output) => output.code === 0,
          (output) =>
            new ServerSourceUpdateError({
              reason: "failed",
              detail: output.stderr.trim() || `git ${args[0]} exited with ${String(output.code)}`,
            }),
        ),
      );
    yield* git(["fetch", "--quiet", "origin", "main"]);
    const changed = yield* git([
      "diff",
      "--name-only",
      source.builtHead,
      "origin/main",
      "--",
      ...OWN_CODE,
    ]);
    return changed.stdout.trim() !== "";
  }),
  start: Effect.fn("FactoryWorkflows.redeployStart")(
    function* (runId) {
      const unavailable = yield* source.systemdUnavailableReason;
      if (unavailable !== null) return { _tag: "failed", detail: unavailable } as const;
      if (yield* source.updateRunning) return { _tag: "busy" } as const;
      if (yield* source.hasActiveRun) return { _tag: "busy" } as const;
      const launched = yield* source.launch({ runId, upstream: "leave" });
      return launched._tag === "already-running" ? ({ _tag: "busy" } as const) : launched;
    },
    Effect.catch((error) => Effect.succeed({ _tag: "failed", detail: error.message } as const)),
  ),
  result: Effect.fn("FactoryWorkflows.redeployResult")(function* (runId) {
    const log = yield* source.log;
    const { lastRunId, lastResult } = parseSourceUpdateLog(log);
    const logTail = log.trimEnd().split("\n").slice(-LOG_TAIL_LINES).join("\n");
    if (lastResult?.runId === runId) {
      return {
        succeeded: lastResult.outcome === "succeeded",
        message: lastResult.message,
        logTail,
      };
    }
    if (yield* source.updateRunning) return null;
    return {
      succeeded: false,
      message:
        lastRunId === runId
          ? "The update stopped without writing its outcome."
          : "Another update replaced its log before it finished.",
      logTail,
    };
  }),
});

export const layer = Layer.effect(
  BuiltInWorkflows,
  Effect.gen(function* () {
    const tasks = yield* FactoryTasks.FactoryTasks;
    const settings = yield* ServerSettings.ServerSettingsService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const vcs = yield* GitVcsDriver.GitVcsDriver;
    const issues = yield* IssueService.IssueService;
    const pullRequests = yield* PullRequestService.PullRequestService;
    const sql = yield* SqlClient.SqlClient;
    const http = yield* HttpClient.HttpClient;
    const processes = yield* ProcessRunner.ProcessRunner;
    const { worktreesDir } = yield* ServerConfig;
    const path = yield* Path.Path;
    const gitFor = (operation: string) => (cwd: string, args: ReadonlyArray<string>) =>
      Effect.map(vcs.execute({ operation, cwd, args, timeoutMs: 120_000 }), (result) =>
        result.stdout.trim(),
      );
    const git = gitFor("factory.baseTouchedSinceFork");
    const fetchPair = (checkout: string, base: string, head: string) => {
      const refs = [`refs/remotes/origin/${base}`, `refs/remotes/origin/${head}`] as const;
      return Effect.as(
        git(checkout, [
          "fetch",
          "--quiet",
          "origin",
          `+refs/heads/${base}:${refs[0]}`,
          `+refs/heads/${head}:${refs[1]}`,
        ]),
        refs,
      );
    };
    const head = (cwd: string) =>
      gitFor("factory.version")(cwd, ["rev-parse", "HEAD"]).pipe(
        Effect.map((sha) => (sha === "" ? null : sha)),
        Effect.orElseSucceed(() => null),
      );
    const source = yield* makeSourceUpdateRun;
    const server = yield* Option.match(yield* sourceCheckoutConfig, {
      onNone: () => Effect.succeed(`v${packageJson.version}`),
      onSome: head,
    });
    const skills = path.join(NodeOS.homedir(), ".agents", "skills", "maestro-worker");
    const files = (listed: string) => listed.split("\n").filter((file) => file !== "");
    const services = yield* Effect.context<
      | HostResources.HostResources
      | ProjectService.ProjectService
      | ProviderRegistry.ProviderRegistry
      | PeerLinks.PeerLinks
      | PeerMcpClient.PeerMcpClient
    >();
    // A refusal is expected while the thread's work runs; the tick tries again a minute later.
    const settled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false),
        ),
      );
    return makeFactoryWorkflows({
      tasks,
      issues,
      intake: [
        t3Feedback(Effect.provideService(readFeedbackReports, SqlClient.SqlClient, sql)),
        externalIssues(issues, (project) =>
          Effect.map(projects.getShell(project), (shell) => {
            // A fork binds its upstream first and its own repository second.
            const bindings = sourceControlDefinitions.issueBindings(
              Option.getOrUndefined(shell)?.repositoryIdentity,
            );
            return bindings.length > 1 ? bindings[0] : undefined;
          }),
        ),
        ciOnMain(MAIN, pullRequests.failedBranchRuns),
        posthogErrors(http, (project) =>
          Effect.map(settings.getSettings, (all) => all.factory.posthog[project]),
        ),
      ],
      version: Effect.map(head(skills), (commit) => ({ server, skills: commit })),
      ...Option.match(source, {
        onNone: () => ({}),
        onSome: (found) => ({ redeploy: redeployFrom(found) }),
      }),
      enabledProjects: Effect.map(settings.getSettings, enabledProjects),
      projectSettings: (project) =>
        Effect.map(settings.getSettings, (all) => factoryProjectSettingsOf(all, project)),
      machines: Effect.provide(machines, services),
      stopOrphan: (thread) => Effect.provide(stopOrphan(thread), services),
      settle: (thread) =>
        thread.environment === undefined
          ? settled(
              Effect.flatMap(Clock.currentTimeMillis, (at) =>
                threads.settleThread({
                  threadId: ThreadId.make(thread.threadId),
                  // A refused command keeps its receipt, so a retry under the same id is refused again.
                  commandId: CommandId.make(`factory:settle:${thread.threadId}:${at}`),
                  byOwnAgent: false,
                }),
              ),
            )
          : settled(Effect.provide(settleLinked(thread), services)),
      baseTouchedSinceFork: Effect.fn("FactoryWorkflows.baseTouchedSinceFork")(function* ({
        checkout,
        base,
        head,
      }) {
        const [baseRef, headRef] = yield* fetchPair(checkout, base, head);
        const from = yield* git(checkout, ["merge-base", baseRef, headRef]);
        const moved = new Set(files(yield* git(checkout, ["diff", "--name-only", from, baseRef])));
        if (moved.size === 0) return false;
        const changes = files(yield* git(checkout, ["diff", "--name-only", from, headRef]));
        return changes.some((file) => moved.has(file));
      }),
      checkMerged: Effect.fn("FactoryWorkflows.checkMerged")(function* ({
        checkout,
        base,
        head,
        command,
      }) {
        const [baseRef, headRef] = yield* fetchPair(checkout, base, head);
        const id = yield* Effect.sync(SecureRandom.ulidUnsafe);
        return yield* runMergedCheck(gitFor("factory.checkMerged"), processes, {
          checkout,
          scratch: path.join(worktreesDir, "factory-checks", id),
          baseRef,
          headRef,
          command,
        });
      }),
      ensureBranch: Effect.fn("FactoryWorkflows.ensureBranch")(function* ({
        project,
        branch,
        from,
      }) {
        const { workspaceRoot: checkout } = yield* Effect.flatMap(
          projects.getById(ProjectId.make(project)),
          Effect.fromOption,
        );
        const run = gitFor("factory.ensureBranch");
        if ((yield* run(checkout, ["ls-remote", "origin", `refs/heads/${branch}`])) !== "") return;
        const fromRef = `refs/remotes/origin/${from}`;
        yield* run(checkout, ["fetch", "--quiet", "origin", `+refs/heads/${from}:${fromRef}`]);
        yield* run(checkout, ["push", "--quiet", "origin", `${fromRef}:refs/heads/${branch}`]);
      }),
    });
  }),
).pipe(Layer.provide(Layer.mergeAll(FactoryTasks.layer, GitVcsDriver.layer, ProcessRunner.layer)));
