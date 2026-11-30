// What the factory's agents submit through `t3_submit_output`. The skills' "Run by the factory"
// sections describe these shapes to the agents.
import { Decision } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decisions = Schema.Array(Decision);

export const NeedsYouOption = Schema.Struct({ value: Schema.String, description: Schema.String });
export type NeedsYouOption = typeof NeedsYouOption.Type;
const options = Schema.optional(Schema.Array(NeedsYouOption));

export const WorkerReport = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("pull-request"), url: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("needs-you"),
    question: Schema.String,
    options,
    decisions,
  }),
  Schema.Struct({
    outcome: Schema.Literal("gave-up"),
    why: Schema.String,
    tryNext: Schema.String,
    decisions,
  }),
]);
export type WorkerReport = typeof WorkerReport.Type;

export const ReviewReport = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("approve"), decisions }),
  Schema.Struct({ outcome: Schema.Literal("changes"), requests: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("needs-you"),
    question: Schema.String,
    options,
    decisions,
  }),
  Schema.Struct({ outcome: Schema.Literal("gave-up"), why: Schema.String, decisions }),
]);
export type ReviewReport = typeof ReviewReport.Type;

export const TicketReport = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("resolved"), resolution: Schema.String, decisions }),
  Schema.Struct({ outcome: Schema.Literal("session"), opening: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("gave-up"),
    why: Schema.String,
    tryNext: Schema.String,
    decisions,
  }),
]);
export type TicketReport = typeof TicketReport.Type;

export const TriageReport = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("file"),
    title: Schema.String,
    body: Schema.String,
    ui: Schema.Boolean,
    decisions,
  }),
  Schema.Struct({ outcome: Schema.Literal("drop"), why: Schema.String, decisions }),
  Schema.Struct({ outcome: Schema.Literal("needs-you"), question: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("gave-up"),
    why: Schema.String,
    tryNext: Schema.String,
    decisions,
  }),
]);
export type TriageReport = typeof TriageReport.Type;

export const VerifyReport = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("passed"), seen: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("failed"),
    check: Schema.String,
    seen: Schema.String,
    decisions,
  }),
  Schema.Struct({ outcome: Schema.Literal("needs-you"), question: Schema.String, decisions }),
  Schema.Struct({
    outcome: Schema.Literal("gave-up"),
    why: Schema.String,
    tryNext: Schema.String,
    decisions,
  }),
]);
export type VerifyReport = typeof VerifyReport.Type;
