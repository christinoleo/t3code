import { EnvironmentId, type WorkflowOpenQuestion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { diffWorkflowQuestions, NOTHING_SEEN } from "./workflowQuestions.logic";

const here = EnvironmentId.make("here");
const question = (runId: string): WorkflowOpenQuestion => ({
  runId,
  name: "needs-you/1",
  title: `Question of ${runId}`,
  askedAt: "2026-11-30T10:00:00.000Z",
});

describe("diffWorkflowQuestions", () => {
  it("announces only what opens after a server's first list, and closes what is answered", () => {
    const first = diffWorkflowQuestions(NOTHING_SEEN, [
      { environmentId: here, questions: [question("waiting")] },
    ]);
    expect(first.opened).toEqual([]);

    const asked = diffWorkflowQuestions(first.seen, [
      { environmentId: here, questions: [question("waiting"), question("new")] },
    ]);
    expect(asked.opened.map((open) => open.runId)).toEqual(["new"]);

    const answered = diffWorkflowQuestions(asked.seen, [
      { environmentId: here, questions: [question("waiting")] },
    ]);
    expect(answered.opened).toEqual([]);
    expect(answered.closed).toHaveLength(1);
  });

  it("announces the first question of a server whose earlier lists were empty", () => {
    const empty = diffWorkflowQuestions(NOTHING_SEEN, [{ environmentId: here, questions: [] }]);
    const asked = diffWorkflowQuestions(empty.seen, [
      { environmentId: here, questions: [question("new")] },
    ]);
    expect(asked.opened.map((open) => open.runId)).toEqual(["new"]);
  });

  it("neither closes nor re-announces questions while a server reconnects", () => {
    const first = diffWorkflowQuestions(NOTHING_SEEN, [
      { environmentId: here, questions: [question("waiting")] },
    ]);
    const away = diffWorkflowQuestions(first.seen, [{ environmentId: here, questions: null }]);
    expect(away.closed).toEqual([]);

    const back = diffWorkflowQuestions(away.seen, [
      { environmentId: here, questions: [question("waiting"), question("asked-meanwhile")] },
    ]);
    expect(back.opened.map((open) => open.runId)).toEqual(["asked-meanwhile"]);
  });
});
