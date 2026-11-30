import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import {
  type EnvironmentWorkflowQuestions,
  workflowQuestionCount,
} from "./workflowQuestions.logic";

export const workflowQuestionsAtom = Atom.make((get): ReadonlyArray<EnvironmentWorkflowQuestions> =>
  get(environmentSummaries.connectedEnvironmentIdsAtom)
    .filter(
      (environmentId) =>
        get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
    )
    .map((environmentId) => ({
      environmentId,
      questions: Option.getOrNull(
        AsyncResult.value(
          get(serverEnvironment.workflowOpenQuestions({ environmentId, input: {} })),
        ),
      ),
    })),
).pipe(Atom.withLabel("workflows:open-questions"));

export function useWorkflowQuestionCount(): number {
  return useAtomValue(workflowQuestionsAtom, workflowQuestionCount);
}
