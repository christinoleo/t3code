import {
  CommandId,
  factoryProjectSettingsOf,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { BuiltInWorkflows } from "../workflows/builtIn.ts";
import { text } from "../workflows/workflow.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { FACTORY_WORKFLOW, FactoryStepError, MAIN, makeFactoryRun, taskTag } from "./factoryRun.ts";
import { runMergedCheck } from "./mergedCheck.ts";

/** A task an agent step filed, as a split, belongs to its run's owning chat, not to the step. */
export const owningChatOf = (
  filer: ThreadId,
  shell: Pick<OrchestrationV2ThreadShell, "workflowRun" | "lineage"> | null,
): ThreadId =>
  shell?.workflowRun !== undefined && shell.lineage.parentThreadId !== null
    ? shell.lineage.parentThreadId
    : filer;

const baseRef = `refs/remotes/origin/${MAIN}`;

const outside = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, (error) => new FactoryStepError({ reason: text(error) }));

/** The factory's workflow, with the store, settings, git and threads of this server behind it. */
export const layer = Layer.effect(
  BuiltInWorkflows,
  Effect.gen(function* () {
    const tasks = yield* FactoryTasks.FactoryTasks;
    const settings = yield* ServerSettings.ServerSettingsService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const vcs = yield* GitVcsDriver.GitVcsDriver;
    const processes = yield* ProcessRunner.ProcessRunner;
    const { worktreesDir } = yield* ServerConfig;
    const path = yield* Path.Path;
    const git = (operation: string) => (cwd: string, args: ReadonlyArray<string>) =>
      Effect.map(vcs.execute({ operation, cwd, args, timeoutMs: 120_000 }), (result) =>
        result.stdout.trim(),
      );
    const checkout = (scope: string) =>
      Effect.map(
        Effect.flatMap(projects.getById(ProjectId.make(scope)), Effect.fromOption),
        (project) => project.workspaceRoot,
      );
    const fetch = (cwd: string, branches: ReadonlyArray<string>) =>
      git("factory.fetch")(cwd, [
        "fetch",
        "--quiet",
        "origin",
        ...branches.map((branch) => `+refs/heads/${branch}:refs/remotes/origin/${branch}`),
      ]);
    const owningChat = (threadId: ThreadId) =>
      Effect.map(threads.getThreadShell(threadId), (shell) => owningChatOf(threadId, shell));
    return [
      makeFactoryRun({
        task: (key) =>
          tasks.byKey(key.scope, key.number).pipe(
            Effect.flatMap((task) =>
              Effect.map(
                task.author.kind === "agent" && task.author.environmentId === undefined
                  ? owningChat(ThreadId.make(task.author.threadId))
                  : Effect.succeed(null),
                (filedBy) => ({
                  generation: task.generation,
                  state: task.state,
                  title: task.title,
                  body: task.body,
                  url: task.url,
                  createdAt: task.createdAt,
                  filedBy,
                }),
              ),
            ),
            Effect.catchTags({ TaskNotFoundError: () => Effect.succeed(null) }),
            outside,
          ),
        move: (key, to, runId, reason) =>
          Effect.flatMap(tasks.byKey(key.scope, key.number), (task) =>
            tasks
              .transition(task.id, to, { kind: "factory", runId }, reason, key.generation)
              .pipe(
                Effect.as(true),
                Effect.catchTags({ TaskTransitionError: () => Effect.succeed(false) }),
              ),
          ).pipe(outside),
        settings: (scope) =>
          Effect.map(settings.getSettings, (all) =>
            factoryProjectSettingsOf(all, ProjectId.make(scope)),
          ).pipe(outside),
        baseHead: Effect.fn("FactoryWorkflows.baseHead")(function* (scope) {
          const cwd = yield* outside(checkout(scope));
          yield* outside(fetch(cwd, [MAIN]));
          return yield* outside(git("factory.baseHead")(cwd, ["rev-parse", baseRef]));
        }),
        checkMerged: Effect.fn("FactoryWorkflows.checkMerged")(function* ({
          scope,
          branch,
          command,
        }) {
          const cwd = yield* outside(checkout(scope));
          yield* outside(fetch(cwd, [MAIN, branch]));
          const id = yield* Effect.sync(SecureRandom.ulidUnsafe);
          return yield* outside(
            runMergedCheck(git("factory.checkMerged"), processes, {
              checkout: cwd,
              scratch: path.join(worktreesDir, "factory-checks", id),
              baseRef,
              headRef: `refs/remotes/origin/${branch}`,
              command,
            }),
          );
        }),
        threadGone: (thread) =>
          Effect.map(
            threads.getThreadShell(ThreadId.make(thread.threadId)),
            (shell) => shell === null || shell.deletedAt !== null,
          ).pipe(outside),
      }),
    ];
  }),
).pipe(Layer.provide(Layer.mergeAll(FactoryTasks.layer, GitVcsDriver.layer, ProcessRunner.layer)));

/**
 * Starts a run for each Ready, unblocked build task of a project whose factory is on: at boot,
 * when a task is filed or changes, and when a project's factory is turned on. A run's key is the
 * task and its generation, so starting one twice is the same run. A task someone drops has its run
 * cancelled.
 */
export const starter = Layer.effectDiscard(
  Effect.gen(function* () {
    const tasks = yield* FactoryTasks.FactoryTasks;
    const settings = yield* ServerSettings.ServerSettingsService;
    const workflows = yield* Workflows.Workflows;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const enabledScopes = Effect.map(settings.getSettings, (all) =>
      Object.entries(all.factory.projects).flatMap(([id, project]) =>
        project.enabled ? [id] : [],
      ),
    );
    const sweep = Effect.gen(function* () {
      for (const scope of yield* enabledScopes) {
        for (const task of yield* tasks.dispatchable(scope)) {
          yield* workflows.start(
            FACTORY_WORKFLOW,
            { scope, number: task.number, generation: task.generation },
            { idempotencyKey: `factory/${scope}/${task.number}/${task.generation}` },
          );
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("The factory could not start its tasks", cause),
      ),
    );
    const cancelRuns = Effect.fn("FactoryWorkflows.cancelRuns")(
      function* (task: FactoryTasks.Task) {
        for (const run of yield* workflows.list({
          tag: taskTag({ scope: task.scope, number: task.number }),
        })) {
          if (run.workflow !== FACTORY_WORKFLOW) continue;
          if (["completed", "stopped", "skipped", "cancelled"].includes(run.status)) continue;
          yield* workflows.cancel(run.runId, "Its task was dropped.");
        }
      },
      (effect) => Effect.ignore(effect),
    );
    /** A task's agents keep their threads across its rounds; they settle once the task ends. */
    const settleSteps = Effect.fn("FactoryWorkflows.settleSteps")(
      function* (task: FactoryTasks.Task) {
        for (const run of yield* workflows.list({
          tag: taskTag({ scope: task.scope, number: task.number }),
        })) {
          if (run.workflow !== FACTORY_WORKFLOW) continue;
          const { steps } = yield* workflows.get(run.runId);
          const local = steps.flatMap((step) =>
            step.threadId !== null && step.environmentId === null ? [step.threadId] : [],
          );
          for (const threadId of new Set(local)) {
            yield* threads
              .settleThread({
                threadId: ThreadId.make(threadId),
                commandId: CommandId.make(`factory:settle:${run.runId}:${threadId}`),
                byOwnAgent: false,
              })
              .pipe(Effect.ignore);
          }
        }
      },
      (effect) => Effect.ignore(effect),
    );
    const changes = yield* tasks.subscribeChanges;
    const settingsChanges = yield* settings.subscribeChanges;
    yield* sweep;
    yield* changes.pipe(
      // A run that dropped its own task ends itself, and says why.
      Stream.runForEach(({ task, by }) =>
        Effect.all(
          [
            task.state === "dropped" && by.kind !== "factory" ? cancelRuns(task) : Effect.void,
            task.state === "done" || task.state === "dropped" ? settleSteps(task) : Effect.void,
            sweep,
          ],
          { discard: true },
        ),
      ),
      Effect.forkScoped,
    );
    yield* settingsChanges.pipe(
      Stream.map((all) =>
        Object.entries(all.factory.projects)
          .flatMap(([id, project]) => (project.enabled ? [id] : []))
          .join("\n"),
      ),
      Stream.changes,
      Stream.runForEach(() => sweep),
      Effect.forkScoped,
    );
  }),
).pipe(Layer.provide(FactoryTasks.layer));
