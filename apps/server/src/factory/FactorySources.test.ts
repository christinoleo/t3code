import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId } from "@t3tools/contracts";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WorkflowStore from "../workflows/WorkflowStore.ts";
import * as FactorySources from "./FactorySources.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { TASK_WORKFLOW, taskRunKey } from "./factoryWorkflow.ts";

const HERE = EnvironmentId.make("env-here");
const database = Layer.merge(SqlitePersistence.layerMemory, MilestoneHub.layer);
const layer = Layer.mergeAll(
  FactorySources.layer.pipe(Layer.provideMerge(FactoryTasks.layer)),
  WorkflowStore.layer,
).pipe(
  Layer.provideMerge(database),
  Layer.provide(
    Layer.mock(ServerEnvironment.ServerEnvironment)({
      getEnvironmentId: Effect.succeed(HERE),
    }),
  ),
);

const agent = (threadId: string) => ({ kind: "agent", threadId }) as const;
const FACTORY = { kind: "factory", runId: "run-1" } as const;

describe("FactorySources", () => {
  it.effect(
    "groups all the work a thread filed at it, with each task's workers and pull request",
    () =>
      Effect.gen(function* () {
        const tasks = yield* FactoryTasks.FactoryTasks;
        const store = yield* WorkflowStore.WorkflowStore;
        const sources = yield* FactorySources.FactorySources;
        const file = (title: string, by: Parameters<typeof tasks.create>[1], parent?: number) =>
          tasks.create(
            {
              scope: "alpha",
              title,
              body: "",
              ...(parent === undefined ? {} : { parent: FactoryTasks.TaskId.make(parent) }),
            },
            by,
          );
        const earlier = yield* file("Shipped last week", agent("thread-lead"));
        yield* tasks.transition(earlier.id, "dropped", FACTORY);
        const epic = yield* file("Epic", agent("thread-lead"));
        const split = yield* file("Split part", agent("thread-worker"), epic.id);
        const done = yield* file("Done part", FACTORY, epic.id);
        yield* tasks.transition(done.id, "dropped", FACTORY);
        const finished = yield* file("Finished alone", agent("thread-idle"));
        yield* tasks.transition(finished.id, "dropped", FACTORY);
        yield* file("Filed by hand", { kind: "person", name: "Leo" });
        const linked = yield* file("Filed from a linked machine", {
          ...agent("thread-lead"),
          environmentId: "env-omarchy",
        });

        const runId = "run-split";
        yield* store.runStarted({
          runId,
          workflow: TASK_WORKFLOW,
          version: 1,
          engineTag: `${TASK_WORKFLOW}@1`,
          idempotencyKey: taskRunKey({ task: split.id, generation: split.generation }),
          input: {},
        });
        yield* store.stepStarted(runId, "build/1", "agent");
        yield* store.stepThread(runId, "build/1", "thread-build", null, "turn-1");
        yield* store.stepEnded(runId, "build/1", "completed", null);
        yield* store.stepResult(runId, "build/1", {
          outcome: "pull-request",
          url: "https://github.com/acme/app/pull/9",
          decisions: [],
        });
        yield* store.stepStarted(runId, "review/1", "agent");
        yield* store.stepEnded(runId, "review/1", "completed", null);
        yield* store.stepResult(runId, "review/1", { outcome: "approved" });
        yield* store.stepStarted(runId, "review/2", "agent");
        yield* store.stepThread(runId, "review/2", "thread-review", "env-linked", "turn-3");
        yield* store.stepThread(runId, "review/1", "thread-review", "env-linked", "turn-2");
        yield* store.stepStarted(runId, "settings", "step");

        expect(yield* sources.read).toEqual([
          {
            threadId: "thread-lead",
            environmentId: HERE,
            tasks: [
              {
                key: "T3-1",
                title: "Shipped last week",
                state: "dropped",
                url: earlier.url,
                workers: [],
              },
              { key: "T3-2", title: "Epic", state: "ready", url: epic.url, workers: [] },
              {
                key: "T3-3",
                title: "Split part",
                state: "ready",
                url: split.url,
                pullRequest: "https://github.com/acme/app/pull/9",
                workers: [
                  {
                    threadId: "thread-build",
                    environmentId: HERE,
                    step: "build/1",
                    running: false,
                  },
                  {
                    threadId: "thread-review",
                    environmentId: "env-linked",
                    step: "review/1",
                    running: false,
                  },
                  {
                    threadId: "thread-review",
                    environmentId: "env-linked",
                    step: "review/2",
                    running: true,
                  },
                ],
              },
              { key: "T3-4", title: "Done part", state: "dropped", url: done.url, workers: [] },
            ],
          },
          {
            threadId: "thread-idle",
            environmentId: HERE,
            tasks: [
              {
                key: "T3-5",
                title: "Finished alone",
                state: "dropped",
                url: finished.url,
                workers: [],
              },
            ],
          },
          {
            threadId: "thread-lead",
            environmentId: "env-omarchy",
            tasks: [
              {
                key: "T3-7",
                title: "Filed from a linked machine",
                state: "ready",
                url: linked.url,
                workers: [],
              },
            ],
          },
        ]);

        yield* tasks.transition(split.id, "dropped", FACTORY);
        yield* tasks.transition(epic.id, "dropped", FACTORY);
        yield* tasks.transition(linked.id, "dropped", FACTORY);
        yield* TestClock.adjust("6 days");
        expect((yield* sources.read).map((source) => source.threadId)).toEqual([
          "thread-lead",
          "thread-idle",
          "thread-lead",
        ]);
        yield* TestClock.adjust("2 days");
        expect(yield* sources.read).toEqual([]);

        yield* file("Next week's work", agent("thread-lead"));
        expect(
          (yield* sources.read).map((source) => source.tasks.map((task) => task.title)),
        ).toEqual([["Next week's work"]]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("lists work no thread filed under no thread once it is past Ready", () =>
    Effect.gen(function* () {
      const tasks = yield* FactoryTasks.FactoryTasks;
      const store = yield* WorkflowStore.WorkflowStore;
      const sources = yield* FactorySources.FactorySources;
      const tracker = { kind: "tracker", url: "https://github.com/acme/app/issues/7" } as const;
      const file = (title: string) => tasks.create({ scope: "alpha", title, body: "" }, tracker);
      yield* file("Waiting in the queue");
      const building = yield* file("Picked up by intake");
      yield* tasks.transition(building.id, "building", FACTORY);
      const stuck = yield* file("Asked Leo");
      yield* tasks.transition(stuck.id, "needs-you", FACTORY);
      const shipped = yield* file("Shipped");
      yield* tasks.transition(shipped.id, "building", FACTORY);
      yield* tasks.transition(shipped.id, "done", FACTORY);

      const runId = "run-intake";
      yield* store.runStarted({
        runId,
        workflow: TASK_WORKFLOW,
        version: 1,
        engineTag: `${TASK_WORKFLOW}@1`,
        idempotencyKey: taskRunKey({ task: building.id, generation: building.generation }),
        input: {},
      });
      yield* store.stepStarted(runId, "build/1", "agent");
      yield* store.stepThread(runId, "build/1", "thread-build", null, "turn-1");

      expect(yield* sources.read).toEqual([
        {
          threadId: null,
          environmentId: HERE,
          tasks: [
            {
              key: "T3-2",
              title: "Picked up by intake",
              state: "building",
              url: building.url,
              workers: [
                { threadId: "thread-build", environmentId: HERE, step: "build/1", running: true },
              ],
            },
            { key: "T3-3", title: "Asked Leo", state: "needs-you", url: stuck.url, workers: [] },
          ],
        },
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a task in Needs you says where its open question is answered", () =>
    Effect.gen(function* () {
      const tasks = yield* FactoryTasks.FactoryTasks;
      const store = yield* WorkflowStore.WorkflowStore;
      const sources = yield* FactorySources.FactorySources;
      const waiting = (title: string) =>
        Effect.gen(function* () {
          const task = yield* tasks.create({ scope: "alpha", title, body: "" }, agent("lead"));
          yield* tasks.transition(task.id, "needs-you", FACTORY);
          const runId = `run-${task.id}`;
          yield* store.runStarted({
            runId,
            workflow: TASK_WORKFLOW,
            version: 1,
            engineTag: `${TASK_WORKFLOW}@1`,
            idempotencyKey: taskRunKey({ task: task.id, generation: task.generation }),
            input: {},
          });
          return runId;
        });
      const ask = (runId: string) =>
        store.waitOpened({
          runId,
          name: "needs-you/1",
          workflow: TASK_WORKFLOW,
          key: undefined,
          token: "token",
          schemaJson: "{}",
          requestJson: JSON.stringify({ title: "Needs you", kind: "needs-you" }),
          watchJson: null,
          deadline: null,
        });

      const built = yield* waiting("Gave up building");
      yield* store.stepStarted(built, "build/1", "agent");
      yield* store.stepThread(built, "build/1", "thread-build", null, "turn-1");
      yield* store.stepEnded(built, "build/1", "completed", null);
      yield* ask(built);

      const session = yield* waiting("Opened a session");
      yield* store.stepStarted(session, "session/1", "agent");
      yield* store.stepThread(session, "session/1", "thread-session", "env-linked", "turn-1");
      yield* store.stepEnded(session, "session/1", "completed", null);
      yield* store.stepResult(session, "session/1", {
        outcome: "session",
        opening: "Let's talk",
        decisions: [],
      });
      yield* ask(session);

      const answered = yield* waiting("Answered already");
      yield* ask(answered);
      yield* store.waitSignalled(answered, "needs-you/1", { choice: "retry" });

      expect(
        (yield* sources.read).flatMap((source) =>
          source.tasks.map((task) => [task.title, task.question]),
        ),
      ).toEqual([
        ["Gave up building", { environmentId: HERE, runId: built }],
        [
          "Opened a session",
          {
            environmentId: HERE,
            runId: session,
            session: { environmentId: "env-linked", threadId: "thread-session" },
          },
        ],
        ["Answered already", undefined],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a poll that cannot decode a row skips it and keeps every subscriber's stream", () =>
    Effect.gen(function* () {
      const tasks = yield* FactoryTasks.FactoryTasks;
      const sources = yield* FactorySources.FactorySources;
      const sql = yield* SqlClient.SqlClient;
      const file = (title: string, threadId: string) =>
        tasks.create({ scope: "alpha", title, body: "" }, agent(threadId));
      yield* file("One", "thread-a");
      const seen: Array<number> = [];
      const live = yield* sources.watch.pipe(
        Stream.tap((value) => Effect.sync(() => seen.push(value.length))),
        Stream.runDrain,
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 millis");
      yield* sql`UPDATE factory_tasks SET author_json = '{"kind":"robot"}' WHERE id = 1`;
      yield* TestClock.adjust("5 seconds");
      yield* sql`UPDATE factory_tasks SET author_json = '{"kind":"agent","threadId":"thread-a"}'`;
      yield* file("Two", "thread-b");
      yield* TestClock.adjust("5 seconds");
      expect(live.pollUnsafe()).toBeUndefined();
      expect(seen).toEqual([1, 2]);
      yield* Fiber.interrupt(live);
    }).pipe(Effect.provide(layer)),
  );
});
