import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { WorkflowRun, WorkflowStep } from "../workflows/WorkflowStore.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { owningChatOf, starter } from "./FactoryWorkflows.ts";

const APP = ProjectId.make("app");
const FACTORY = { kind: "factory", runId: "run-b" } as const;

it.effect(
  "a task starts when it is filed and when it is unblocked, a drop cancels its run, and its agents' threads settle once it ends",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const cancelled = yield* Deferred.make<string>();
      const settled = yield* Queue.unbounded<string>();
      const workflows = Layer.mock(Workflows.Workflows)({
        start: (_workflow, _input, options) =>
          Effect.as(Queue.offer(started, options.idempotencyKey), {
            runId: options.idempotencyKey,
          }),
        list: (query) =>
          Effect.succeed([
            {
              runId: `run of ${query?.tag}`,
              workflow: "factory",
              status: "running",
            } as WorkflowRun,
          ]),
        cancel: (runId) => Deferred.succeed(cancelled, runId),
        get: (runId) =>
          Effect.succeed({
            run: { runId } as WorkflowRun,
            steps: [
              { threadId: `builder of ${runId}`, environmentId: null },
              { threadId: `builder of ${runId}`, environmentId: null },
              { threadId: `reviewer of ${runId}`, environmentId: null },
              { threadId: "elsewhere", environmentId: "laptop" },
            ] as Array<WorkflowStep>,
            references: [],
          }),
      });
      // The builder thread is kept between a build and its fix round, then settled with the task.
      const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
        settleThread: (input) => Effect.as(Queue.offer(settled, input.threadId), { sequence: 0 }),
      });
      const tasksLayer = FactoryTasks.layer.pipe(
        Layer.provideMerge(
          Layer.merge(
            SqlitePersistence.layerMemory,
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("env")),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const tasks = yield* FactoryTasks.FactoryTasks;
        const file = (title: string, blockedBy?: ReadonlyArray<FactoryTasks.TaskId>) =>
          tasks.create({ scope: APP, title, body: "", blockedBy }, { kind: "person", name: "you" });

        const store = yield* file("Store");
        expect(yield* Queue.take(started)).toBe("factory/app/1/0");

        yield* file("Panel", [store.id]);
        // Filing the blocked task looks again, and finds only the one already started.
        expect(yield* Queue.take(started)).toBe("factory/app/1/0");
        for (const state of ["building", "reviewing"] as const) {
          yield* tasks.transition(store.id, state, FACTORY);
        }
        expect(yield* Queue.size(settled)).toBe(0);
        yield* tasks.transition(store.id, "done", FACTORY);
        expect([yield* Queue.take(settled), yield* Queue.take(settled)]).toEqual([
          "builder of run of task:app:1",
          "reviewer of run of task:app:1",
        ]);
        expect(yield* Queue.take(started)).toBe("factory/app/2/0");

        // A run that drops its own task stops itself; only someone else's drop cancels it.
        const cache = yield* file("Cache");
        yield* tasks.transition(cache.id, "dropped", FACTORY);

        const panel = yield* tasks.byKey(APP, 2);
        yield* tasks.transition(panel.id, "dropped", { kind: "person", name: "you" });
        expect(yield* Deferred.await(cancelled)).toBe("run of task:app:2");
      }).pipe(
        Effect.provide(
          starter.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                tasksLayer,
                workflows,
                threads,
                ServerSettings.ServerSettingsService.layerTest({
                  factory: { projects: { [APP]: { enabled: true } } },
                }),
              ),
            ),
          ),
        ),
      );
    }),
);

it("a task a step split off belongs to the chat that owns the step's run", () => {
  const chat = ThreadId.make("chat");
  const builder = ThreadId.make("builder");
  const step = {
    workflowRun: {
      environmentId: EnvironmentId.make("env"),
      runId: "r",
      workflow: "factory",
      step: "build/0",
    },
    lineage: {
      parentThreadId: chat,
      relationshipToParent: "subagent" as const,
      rootThreadId: chat,
    },
  };
  expect(owningChatOf(builder, step)).toBe(chat);
  expect(
    owningChatOf(chat, {
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: chat },
    }),
  ).toBe(chat);
  expect(owningChatOf(builder, null)).toBe(builder);
});
