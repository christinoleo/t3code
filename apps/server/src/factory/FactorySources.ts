import {
  EnvironmentId,
  type FactoryQuestion,
  type FactorySources as Sources,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  displayKey,
  FactoryTasks,
  layer as FactoryTasksLayer,
  TaskStoreError,
} from "./FactoryTasks.ts";
import { TASK_WORKFLOW, taskRunKey } from "./factoryWorkflow.ts";

export class FactorySources extends Context.Service<
  FactorySources,
  {
    readonly read: Effect.Effect<Sources, TaskStoreError>;
    /** `read` now and again whenever it changes. */
    readonly watch: Stream.Stream<Sources>;
  }
>()("t3/factory/FactorySources") {}

const WATCH_EVERY = "5 seconds";

const make = Effect.gen(function* () {
  const tasks = yield* FactoryTasks;
  const sql = yield* SqlClient.SqlClient;
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;

  const workerEnvironment = (id: string | null) => (id === null ? here : EnvironmentId.make(id));

  const read = Effect.gen(function* () {
    const groups = yield* tasks.bySource;
    const keys = groups.flatMap((group) =>
      group.tasks.map((task) => taskRunKey({ task: task.id, generation: task.generation })),
    );
    const steps =
      keys.length === 0
        ? []
        : yield* sql<{
            readonly idempotency_key: string;
            readonly name: string;
            readonly status: string;
            readonly thread_id: string;
            readonly environment_id: string | null;
            readonly pull_request: string | null;
            readonly opened_session: number;
          }>`
            SELECT r.idempotency_key, s.name, s.status, s.thread_id, s.environment_id,
              CASE WHEN json_valid(s.result_json)
                AND json_extract(s.result_json, '$.outcome') = 'pull-request'
              THEN json_extract(s.result_json, '$.url') END AS pull_request,
              CASE WHEN json_valid(s.result_json)
                AND json_extract(s.result_json, '$.outcome') = 'session'
              THEN 1 ELSE 0 END AS opened_session
            FROM workflow_runs r JOIN workflow_steps s ON s.run_id = r.run_id
            WHERE r.workflow = ${TASK_WORKFLOW} AND r.idempotency_key IN ${sql.in(keys)}
              AND s.kind = 'agent' AND s.thread_id IS NOT NULL
            ORDER BY s.started_at, s.name
          `.pipe(Effect.mapError((cause) => new TaskStoreError({ operation: "sources", cause })));
    const asking =
      keys.length === 0
        ? []
        : yield* sql<{ readonly idempotency_key: string; readonly run_id: string }>`
            SELECT DISTINCT r.idempotency_key, r.run_id
            FROM workflow_runs r JOIN workflow_waits w ON w.run_id = r.run_id
            WHERE r.workflow = ${TASK_WORKFLOW} AND r.idempotency_key IN ${sql.in(keys)}
              AND w.request_json IS NOT NULL AND w.signalled_at IS NULL
          `.pipe(Effect.mapError((cause) => new TaskStoreError({ operation: "sources", cause })));
    return groups.map((group) => ({
      threadId: group.threadId === null ? null : ThreadId.make(group.threadId),
      environmentId:
        group.environmentId === undefined ? here : EnvironmentId.make(group.environmentId),
      tasks: group.tasks.map((task) => {
        const key = taskRunKey({ task: task.id, generation: task.generation });
        const run = steps.filter((step) => step.idempotency_key === key);
        const pullRequest = run.findLast((step) => step.pull_request !== null)?.pull_request;
        const last = run.at(-1);
        const runId = asking.find((wait) => wait.idempotency_key === key)?.run_id;
        const question: FactoryQuestion | undefined =
          task.state !== "needs-you" || runId === undefined
            ? undefined
            : {
                environmentId: here,
                runId,
                ...(last?.opened_session === 1
                  ? {
                      session: {
                        environmentId: workerEnvironment(last.environment_id),
                        threadId: ThreadId.make(last.thread_id),
                      },
                    }
                  : {}),
              };
        return {
          key: displayKey(task),
          title: task.title,
          state: task.state,
          url: task.url,
          ...(pullRequest == null ? {} : { pullRequest }),
          workers: run.map((step) => ({
            threadId: ThreadId.make(step.thread_id),
            environmentId: workerEnvironment(step.environment_id),
            step: step.name,
            running: step.status === "running",
          })),
          ...(question === undefined ? {} : { question }),
        };
      }),
    }));
  }).pipe(Effect.withSpan("FactorySources.read"));

  const watch = yield* Stream.tick(WATCH_EVERY).pipe(
    Stream.mapEffect(() =>
      // A row this build cannot decode dies rather than fails; it must not end every client's stream.
      read.pipe(
        Effect.asSome,
        Effect.catchCause((cause) =>
          Effect.as(Effect.logWarning("factory sources could not be read", cause), Option.none()),
        ),
      ),
    ),
    Stream.filter(Option.isSome),
    Stream.map((found) => found.value),
    Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
    // One poll serves every client while any is subscribed.
    Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
  );

  return FactorySources.of({ read, watch });
});

export const layer = Layer.effect(FactorySources, make).pipe(Layer.provide(FactoryTasksLayer));
