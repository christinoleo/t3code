import * as Schema from "effect/Schema";
import { TASK_STATES, TaskState } from "@t3tools/contracts/factory";

export const Actor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("factory"), runId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("person"), name: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    threadId: Schema.String,
    /** A linked machine's thread; unset is this machine's. */
    environmentId: Schema.optional(Schema.String),
  }),
  // Only on rows the first factory's tracker mirror wrote.
  Schema.Struct({ kind: Schema.Literal("tracker"), url: Schema.String }),
]);
export type Actor = typeof Actor.Type;

export const isOpen = (state: TaskState) => TASK_STATES[state].category === "open";

export const OPEN_STATES = TaskState.literals.filter(isOpen);

type Moves = Partial<Record<TaskState, ReadonlyArray<TaskState>>>;

const outside: Moves = {
  ...Object.fromEntries(OPEN_STATES.map((state) => [state, ["dropped"]])),
  dropped: ["ready"],
};
const byHand: Moves = { ...outside, done: ["ready"] };

const MOVES: Record<Actor["kind"], Moves> = {
  factory: {
    ready: ["building", "dropped"],
    // Done straight from Building when its pull request was merged by hand.
    building: ["reviewing", "done", "dropped"],
    reviewing: ["building", "done", "dropped"],
  },
  person: byHand,
  agent: byHand,
  tracker: outside,
};

export const refusal = (from: TaskState, to: TaskState, actor: Actor): string | null => {
  if (MOVES[actor.kind][from]?.includes(to)) return null;
  if (actor.kind !== "factory" && isOpen(to) && to !== "ready") {
    return `${TASK_STATES[to].name} is set by the factory.`;
  }
  return `A task cannot go from ${TASK_STATES[from].name} to ${TASK_STATES[to].name}.`;
};

/** A closed task brought back is a new generation, so the factory starts a fresh run for it. */
export const revives = (from: TaskState, to: TaskState) => !isOpen(from) && isOpen(to);
