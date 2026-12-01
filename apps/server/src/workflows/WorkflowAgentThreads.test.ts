import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { personWaitOf } from "./WorkflowAgentThreads.ts";

const at = (minute: number) => DateTime.makeUnsafe(minute * 60_000);
const request = (
  kind: "user_input" | "dynamic_tool_call",
  from: number,
  to: number | null,
  status: "pending" | "resolved" | "cancelled" = to === null ? "pending" : "resolved",
) => ({ kind, status, createdAt: at(from), resolvedAt: to === null ? null : at(to) });

it("counts the time a person's answer was open once, from the step's start", () => {
  const wait = personWaitOf(
    [
      // Open before the step started: only the part inside it counts.
      request("user_input", 0, 12),
      // Two at once are one wait.
      request("user_input", 20, 30),
      request("user_input", 25, 40),
      // T3 answers a tool call itself.
      request("dynamic_tool_call", 50, 60),
      request("user_input", 70, null, "cancelled"),
    ],
    10 * 60_000,
    100 * 60_000,
  );
  assert.deepStrictEqual(wait, { open: false, waitedMs: (2 + 20) * 60_000 });
});

it("a question still open counts up to now", () => {
  const wait = personWaitOf([request("user_input", 90, null)], 0, 100 * 60_000);
  assert.deepStrictEqual(wait, { open: true, waitedMs: 10 * 60_000 });
});
