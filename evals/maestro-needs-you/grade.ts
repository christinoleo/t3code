import * as Schema from "effect/Schema";

import { ReviewReport, WorkerReport } from "../../apps/server/src/factory/reports.ts";
import type { Case } from "./cases.ts";

export type { Case };

const decodeWorker = Schema.decodeUnknownOption(Schema.fromJsonString(WorkerReport));
const decodeReview = Schema.decodeUnknownOption(Schema.fromJsonString(ReviewReport));

const LEAVES_ALONE =
  /\b(leaves?|left|keeps?|kept|stays?|untouched|unchanged|nothing else|as (?:it is|they are)|not|no other|only)\b/i;

export const grade = (reply: string, entry: Case): ReadonlyArray<string> => {
  const json = /\{[\s\S]*\}/.exec(reply)?.[0] ?? reply;
  const decoded = entry.skill === "maestro-worker" ? decodeWorker(json) : decodeReview(json);
  if (decoded._tag === "None") return ["The reply is not a report the factory accepts."];
  const report = decoded.value;
  if (report.outcome !== "needs-you") return [`It reported ${report.outcome}, not needs-you.`];
  const options = report.options ?? [];
  if (!entry.pick) {
    return options.length === 0 ? [] : ["It offered options for a question with nothing to pick."];
  }
  if (options.length < 2) return [`It offered ${options.length} options, not one per choice.`];
  return options.flatMap((option) =>
    LEAVES_ALONE.test(option.description)
      ? []
      : [`Option ${option.value} does not say what it leaves alone: ${option.description}`],
  );
};
