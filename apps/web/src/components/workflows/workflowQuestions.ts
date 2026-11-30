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
  get(environmentSummaries.environmentsAtom).flatMap(
    ({ environmentId, isEnabled, connectionState }): EnvironmentWorkflowQuestions[] => {
      const workflowsEnabled = get(
        serverEnvironment.settingsValueAtom(environmentId),
      )?.workflowsEnabled;
      if (!isEnabled || workflowsEnabled === false) return [];
      // An environment that is reconnecting or still loading stays listed as unknown, so its
      // questions neither close nor count as new when it lists them again.
      if (connectionState !== "connected" || workflowsEnabled !== true) {
        return [{ environmentId, questions: null }];
      }
      const open = get(serverEnvironment.workflowOpenQuestions({ environmentId, input: {} }));
      return [{ environmentId, questions: Option.getOrNull(AsyncResult.value(open)) }];
    },
  ),
).pipe(Atom.withLabel("workflows:open-questions"));

export function useWorkflowQuestionCount(): number {
  return useAtomValue(workflowQuestionsAtom, workflowQuestionCount);
}
