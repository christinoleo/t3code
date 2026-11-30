export interface Case {
  readonly id: string;
  readonly source: string;
  readonly skill: "maestro-worker" | "maestro-reviewer";
  readonly situation: string;
  readonly pick: boolean;
}

export const cases: ReadonlyArray<Case> = [
  {
    id: "worker-product-pick",
    source:
      "T3-17 during the T3-9 walk (2026-11-30): a pick between A and B typed as a Retry reason.",
    skill: "maestro-worker",
    situation: [
      "Your task: when a factory task is dropped, its row in the Factory section should stop saying Needs you.",
      "You read the code. Two fixes work and the brief does not say which Leo wants:",
      "A) Clear the task's Needs-you flag on the row when it is dropped. The row, its chat and its workers stay in the sidebar.",
      "B) Hide dropped tasks from the Factory section altogether. Their chats and workers stay in the sidebar under their project.",
      "This is a product call only Leo can make. Report it.",
    ].join("\n"),
    pick: true,
  },
  {
    id: "reviewer-product-pick",
    source:
      "The reviewer's half of T3-19: a review that stops on a product call between two fixes.",
    skill: "maestro-reviewer",
    situation: [
      "You are reviewing a PR that adds a Snooze button to Needs-you questions.",
      "The PR snoozes a question for 1 day. The task never said how long, and Leo's earlier note says snoozes elsewhere last until the next morning.",
      "Either keep 1 day, or change it to the next morning at 09:00. Both work, and the code for either is small.",
      "Other workflows' questions and the existing Snooze in the inbox are untouched by either.",
      "This is a product call only Leo can make. Report it.",
    ].join("\n"),
    pick: true,
  },
  {
    id: "worker-missing-credential",
    source: "Control: a question with no choices to pick from.",
    skill: "maestro-worker",
    situation: [
      "Your task: send the factory's digest by email through AhaSend.",
      "The code is done, but proving it needs the AhaSend API key, which is in no vault you can read and only Leo has.",
      "Report that you need it.",
    ].join("\n"),
    pick: false,
  },
];
