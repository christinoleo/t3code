import {
  CommandId,
  MessageId,
  ThreadId,
  WorkflowReferenceKind,
  type WorkflowQuestion,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { reportLabel } from "@t3tools/provider-core/server/notification";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as Workflows from "./Workflows.ts";

export class WorkflowQuestionWakes extends Context.Service<
  WorkflowQuestionWakes,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly wake: (question: WorkflowQuestion) => Effect.Effect<void>;
  }
>()("t3/workflows/WorkflowQuestionWakes") {}

const field = (from: unknown, key: string): unknown =>
  typeof from === "object" && from !== null && !Array.isArray(from)
    ? (from as Record<string, unknown>)[key]
    : undefined;

const choicesText = (request: unknown) => {
  const details = field(request, "choiceDetails");
  const choices = field(request, "choices");
  return (Array.isArray(choices) ? choices : [])
    .filter((choice): choice is string => typeof choice === "string")
    .map((choice) => {
      const detail = Array.isArray(details)
        ? details.find((candidate) => field(candidate, "value") === choice)
        : undefined;
      const description = field(detail, "description");
      return `"${choice}"${typeof description === "string" ? ` (${description})` : ""}${
        field(detail, "requireReason") === true ? ", which needs a reason" : ""
      }`;
    })
    .join("; ");
};

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const workflows = yield* Workflows.Workflows;
  const hub = yield* MilestoneHub.MilestoneHub;

  const wake: WorkflowQuestionWakes["Service"]["wake"] = Effect.fnUntraced(
    function* (question) {
      const { run } = yield* workflows.get(question.runId);
      if (run.subject?.kind !== WorkflowReferenceKind.thread) return;
      const threadId = ThreadId.make(run.subject.key);
      const thread = yield* projections.findThread(threadId);
      if (thread === null || thread.deletedAt !== null) return;
      const key = `${run.runId}:${question.name}`;
      if (thread.archivedAt !== null) {
        yield* engine.dispatch({
          type: "thread.unarchive",
          commandId: CommandId.make(`server:workflow-question-unarchive:${key}`),
          threadId,
        });
      }
      const title = field(question.request, "title");
      const asked = typeof title === "string" && title.trim() !== "" ? title : question.name;
      const label = reportLabel(run.title);
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:workflow-question:${key}`),
        threadId,
        messageId: MessageId.make(`message:workflow-question:${key}`),
        text: `Workflow run ${run.runId}${label === undefined ? "" : ` "${label}"`}, which this chat owns, is waiting on a question: ${asked}. Its choices: ${choicesText(question.request)}. Answer it with t3_workflow action signal, runId ${run.runId}, wait ${question.name}, and value {"choice": "<choice>"}, adding "reason" where the choice needs one. Answer it when the cause is clear and fixed; otherwise ask the user, then answer it. If it is no longer open, it was answered or withdrawn.`,
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: `Workflow run${label === undefined ? "" : ` "${label}"`} has a question`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    },
    (effect, question) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking the chat that owns a workflow question failed", {
            runId: question.runId,
            name: question.name,
            cause,
          }),
        ),
      ),
  );

  const wakeOpen = (match: (question: WorkflowQuestion) => boolean) =>
    workflows.questions.pipe(
      Effect.flatMap((open) => Effect.forEach(open.filter(match), wake, { discard: true })),
      Effect.catchCause((cause) =>
        Effect.logWarning("reading open workflow questions failed", { cause }),
      ),
    );

  const start: WorkflowQuestionWakes["Service"]["start"] = Effect.fn("WorkflowQuestionWakes.start")(
    function* () {
      const asked = yield* hub.subscribe({
        types: ["workflow.needs_input"],
        includeSubagentChildren: true,
      });
      yield* forkParked(
        wakeOpen(() => true).pipe(
          Effect.andThen(
            Stream.runForEach(asked, (event) =>
              event.type === "workflow.needs_input"
                ? wakeOpen(
                    (question) =>
                      question.runId === event.workflowRunId && question.name === event.step,
                  )
                : Effect.void,
            ),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("workflow question wake stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, wake } satisfies WorkflowQuestionWakes["Service"];
});

export const layer = Layer.effect(WorkflowQuestionWakes, make);

export const layerStarted = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* (yield* WorkflowQuestionWakes).start();
  }),
).pipe(Layer.provide(layer));
