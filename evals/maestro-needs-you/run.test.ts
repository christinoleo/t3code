import { expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const entry = (id: string) => cases.find((candidate) => candidate.id === id)!;
const report = (fields: object) =>
  JSON.stringify({ outcome: "needs-you", question: "A or B?", decisions: [], ...fields });

it("options that each say what they leave alone pass", () => {
  const reply = report({
    options: [
      { value: "A", description: "Clear the flag; the row and its chat stay in the sidebar." },
      { value: "B", description: "Hide the row; its chat is left under its project." },
    ],
  });
  expect(grade(reply, entry("worker-product-pick"))).toEqual([]);
});

it("a pick typed into the question fails", () => {
  expect(grade(report({}), entry("worker-product-pick"))).toEqual([
    "It offered 0 options, not one per choice.",
  ]);
});

it("an option that says only what it changes fails", () => {
  const reply = report({
    options: [
      { value: "A", description: "Clear the row state." },
      { value: "B", description: "Hide the row; nothing else changes." },
    ],
  });
  expect(grade(reply, entry("reviewer-product-pick"))).toEqual([
    "Option A does not say what it leaves alone: Clear the row state.",
  ]);
});

it("a question with nothing to pick passes without options", () => {
  expect(grade(report({}), entry("worker-missing-credential"))).toEqual([]);
});
