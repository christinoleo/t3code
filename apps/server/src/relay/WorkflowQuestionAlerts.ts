import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import type { OpenQuestion } from "../workflows/WorkflowStore.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";

const questionAlertId = (question: Pick<OpenQuestion, "runId" | "name">) =>
  ThreadId.make(`workflow-question:${question.runId}:${question.name}`);

export function workflowQuestionActivity(
  environmentId: EnvironmentId,
  question: OpenQuestion,
): RelayAgentActivityState {
  return {
    environmentId,
    threadId: questionAlertId(question),
    projectTitle: "Workflows",
    threadTitle: question.title.trim() || question.name,
    phase: "waiting_for_input",
    headline: "Waiting for input",
    modelTitle: "Workflows",
    updatedAt: question.askedAt,
    deepLink: `/workflows/${encodeURIComponent(environmentId)}/${encodeURIComponent(question.runId)}`,
  };
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    let published = new Set<ThreadId>();
    yield* workflows.openQuestions.pipe(
      Stream.runForEach(
        Effect.fnUntraced(function* (questions) {
          const open = new Map(
            questions.map((question) => [questionAlertId(question), question]),
          );
          for (const [id, question] of open) {
            yield* relay.publishActivity(id, workflowQuestionActivity(environmentId, question));
          }
          for (const id of published) {
            if (!open.has(id)) yield* relay.publishActivity(id, null);
          }
          published = new Set(open.keys());
        }),
      ),
      Effect.forkScoped,
    );
  }),
);
