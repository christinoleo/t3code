import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import type { OpenQuestion } from "../workflows/WorkflowStore.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";
import * as WorkflowQuestionAlerts from "./WorkflowQuestionAlerts.ts";

const question = (runId: string, name: string, title: string): OpenQuestion => ({
  runId,
  name,
  title,
  askedAt: "2026-11-30T12:00:00.000Z",
});

it.effect("alerts each open Workflows question, and clears only the one that closed", () =>
  Effect.gen(function* () {
    const lists = yield* Queue.unbounded<ReadonlyArray<OpenQuestion>>();
    const published =
      yield* Queue.unbounded<
        readonly [string, RelayAgentActivityState["phase"] | null, string | null]
      >();
    yield* Layer.build(WorkflowQuestionAlerts.layer).pipe(
      Effect.provideService(
        Workflows.Workflows,
        Workflows.Workflows.of({ ...Workflows.disabled, openQuestions: Stream.fromQueue(lists) }),
      ),
      Effect.provide(
        Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({
          publishActivity: (id, state) =>
            Queue.offer(published, [id, state?.phase ?? null, state?.deepLink ?? null]),
        }),
      ),
      Effect.provideService(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
        getDescriptor: Effect.die("unused"),
      }),
    );

    yield* Queue.offer(lists, [
      question("run-1", "needs-you/1", "T3-10 needs you: which relay?"),
      question("run-2", "approve", "Approve to build"),
    ]);
    assert.deepStrictEqual(yield* Queue.takeN(published, 2), [
      ["workflow-question:run-1:needs-you/1", "waiting_for_input", "/workflows/env-1/run-1"],
      ["workflow-question:run-2:approve", "waiting_for_input", "/workflows/env-1/run-2"],
    ]);

    yield* Queue.offer(lists, [question("run-2", "approve", "Approve to build")]);
    assert.deepStrictEqual(yield* Queue.takeN(published, 2), [
      ["workflow-question:run-2:approve", "waiting_for_input", "/workflows/env-1/run-2"],
      ["workflow-question:run-1:needs-you/1", null, null],
    ]);
  }).pipe(Effect.scoped),
);
