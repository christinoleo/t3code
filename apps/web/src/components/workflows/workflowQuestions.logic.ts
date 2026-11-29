import type { EnvironmentId, WorkflowOpenQuestion } from "@t3tools/contracts";

export interface EnvironmentWorkflowQuestions {
  readonly environmentId: EnvironmentId;
  readonly questions: ReadonlyArray<WorkflowOpenQuestion> | null;
}

export interface KnownWorkflowQuestion extends WorkflowOpenQuestion {
  readonly environmentId: EnvironmentId;
}

export const workflowQuestionCount = (across: ReadonlyArray<EnvironmentWorkflowQuestions>) =>
  across.reduce((count, { questions }) => count + (questions?.length ?? 0), 0);

export const workflowQuestionKey = (
  question: Pick<KnownWorkflowQuestion, "environmentId" | "runId" | "name">,
) => JSON.stringify([question.environmentId, question.runId, question.name]);

export interface WorkflowQuestionsSeen {
  readonly questions: ReadonlyMap<string, KnownWorkflowQuestion>;
  readonly listed: ReadonlySet<EnvironmentId>;
}

export const NOTHING_SEEN: WorkflowQuestionsSeen = { questions: new Map(), listed: new Set() };

export function diffWorkflowQuestions(
  seen: WorkflowQuestionsSeen,
  across: ReadonlyArray<EnvironmentWorkflowQuestions>,
) {
  const questions = new Map<string, KnownWorkflowQuestion>();
  const listed = new Set<EnvironmentId>();
  const opened: KnownWorkflowQuestion[] = [];
  for (const { environmentId, questions: open } of across) {
    if (open === null) {
      for (const [key, question] of seen.questions) {
        if (question.environmentId === environmentId) questions.set(key, question);
      }
      if (seen.listed.has(environmentId)) listed.add(environmentId);
      continue;
    }
    listed.add(environmentId);
    for (const question of open) {
      const entry = { ...question, environmentId };
      const key = workflowQuestionKey(entry);
      questions.set(key, entry);
      if (!seen.questions.has(key) && seen.listed.has(environmentId)) opened.push(entry);
    }
  }
  const closed = [...seen.questions.keys()].filter((key) => !questions.has(key));
  return { seen: { questions, listed } satisfies WorkflowQuestionsSeen, opened, closed };
}
