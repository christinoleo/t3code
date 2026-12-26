import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as FactoryFixtures from "../../testkit/FactoryFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { tags, wait, workflow } from "../workflows/workflow.ts";
import { WorkflowAgentError, WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import { unavailable, WorkflowForge } from "../workflows/WorkflowForge.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { FACTORY_WORKFLOW, TaskKey, taskTag } from "./factoryRun.ts";
import { owningChatOf, starter } from "./FactoryWorkflows.ts";

const APP = ProjectId.make("app");
const FACTORY = { kind: "factory", runId: "run-b" } as const;

/** Stands in for the factory's own run, which would move the task the test moves itself. */
const parked = workflow(FACTORY_WORKFLOW, { version: 1, payload: TaskKey }, (key) =>
  Effect.andThen(tags([taskTag(key)]), wait("parked", { returns: TaskKey })),
);
const noAgent = new WorkflowAgentError({ reason: "A parked run starts no agent." });
const noAgents = WorkflowAgents.of({
  start: () => Effect.fail(noAgent),
  result: () => Effect.fail(noAgent),
  interrupt: () => Effect.succeed("ended"),
});

it.effect(
  "a task starts when it is filed and when it is unblocked, and a drop cancels its run",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<{ readonly key: string; readonly runId: string }>();
      const workflows = Layer.effect(
        Workflows.Workflows,
        Effect.map(Workflows.Workflows, (real) =>
          Workflows.Workflows.of({
            ...real,
            start: (name, input, options) =>
              Effect.tap(real.start(name, input, options), ({ runId }) =>
                Queue.offer(started, { key: options.idempotencyKey, runId }),
              ),
          }),
        ),
      ).pipe(
        Layer.provide(
          WorkflowEngine.layer([parked]).pipe(
            Layer.provide(Layer.succeed(WorkflowAgents, noAgents)),
            Layer.provide(Layer.succeed(WorkflowForge, unavailable)),
            Layer.provide(NodeCrypto.layer),
          ),
        ),
      );
      const nextStart = Effect.map(Queue.take(started), (start) => start.key);
      const runOf = (key: string): Effect.Effect<string> =>
        Effect.flatMap(Queue.take(started), (start) =>
          start.key === key ? Effect.succeed(start.runId) : runOf(key),
        );
      const body = Effect.gen(function* () {
        const tasks = yield* FactoryTasks.FactoryTasks;
        const runs = yield* Workflows.Workflows;
        const file = (title: string, blockedBy?: ReadonlyArray<FactoryTasks.TaskId>) =>
          tasks.create({ scope: APP, title, body: "", blockedBy }, { kind: "person", name: "you" });

        const store = yield* file("Store");
        expect(yield* nextStart).toBe("factory/app/1/0");

        yield* file("Panel", [store.id]);
        // Filing the blocked task looks again, and finds only the one already started.
        expect(yield* nextStart).toBe("factory/app/1/0");
        for (const state of ["building", "reviewing", "done"] as const) {
          yield* tasks.transition(store.id, state, FACTORY);
        }
        const panelRun = yield* runOf("factory/app/2/0");

        // A run that drops its own task stops itself; only someone else's drop cancels it.
        const cache = yield* file("Cache");
        const cacheRun = yield* runOf("factory/app/3/0");
        yield* tasks.transition(cache.id, "dropped", FACTORY);

        const panel = yield* tasks.byKey(APP, 2);
        yield* tasks.transition(panel.id, "dropped", { kind: "person", name: "you" });
        yield* runs.waitFor(panelRun, (run) => run.status === "cancelled");
        expect((yield* runs.get(cacheRun)).run.status).toBe("waiting");
      });
      yield* Effect.raceFirst(
        body.pipe(
          Effect.provide(
            starter.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  FactoryTasks.layer,
                  workflows,
                  ServerSettings.ServerSettingsService.layerTest({
                    factory: { projects: { [APP]: { enabled: true } } },
                  }),
                ),
              ),
              Layer.provideMerge(FactoryFixtures.layerEnvironment("env")),
              Layer.provideMerge(SqlitePersistence.layerMemory),
            ),
          ),
        ),
        // The engine polls on the clock.
        Effect.forever(TestClock.adjust("1 second")),
      );
    }),
);

it("a task a step split off belongs to the chat its run is about", () => {
  const chat = ThreadId.make("chat");
  const builder = ThreadId.make("builder");
  const step = {
    workflowRun: {
      environmentId: EnvironmentId.make("env"),
      runId: "r",
      workflow: "factory",
      step: "build/0",
    },
  };
  expect(owningChatOf(builder, step, { kind: "thread", key: chat })).toBe(chat);
  expect(owningChatOf(chat, {}, null)).toBe(chat);
  expect(owningChatOf(builder, null, null)).toBe(builder);
  // A worker of a run about no chat: the parts get no owner.
  expect(owningChatOf(builder, step, null)).toBeNull();
  expect(owningChatOf(builder, step, { kind: "url", key: "https://example.com" })).toBeNull();
});
