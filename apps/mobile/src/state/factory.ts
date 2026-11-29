import { useAtomValue } from "@effect/atom-react";
import { factoryThreadState, type EnvironmentId, type FactoryThreadState } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";

const workflowsEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  get(connectedEnvironmentIdsAtom).filter(
    (environmentId) =>
      get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
  ),
).pipe(Atom.withLabel("mobile-factory:workflows-environment-ids"));

/**
 * The state of the factory work each chat filed, keyed `<environment>:<thread>`. A chat may file
 * into a factory on another machine, so every connected factory is read.
 */
export const factoryThreadStatesAtom = Atom.make(
  (get): ReadonlyMap<string, FactoryThreadState> =>
    new Map(
      get(workflowsEnvironmentIdsAtom).flatMap((environmentId) =>
        AsyncResult.getOrElse(
          get(serverEnvironment.factorySources({ environmentId, input: {} })),
          () => [],
        ).flatMap((source) => {
          const state = factoryThreadState(source);
          return source.threadId === null || state === null
            ? []
            : [[`${source.environmentId}:${source.threadId}`, state] as const];
        }),
      ),
    ),
).pipe(Atom.withLabel("mobile-factory:thread-states"));

export function useFactoryThreadState(environmentId: EnvironmentId, threadId: string) {
  return useAtomValue(
    factoryThreadStatesAtom,
    (states) => states.get(`${environmentId}:${threadId}`) ?? null,
  );
}

/** What waits on a person across connected environments: open questions and paused runs. */
export const workflowsNeedsYouCountAtom = Atom.make((get) =>
  get(workflowsEnvironmentIdsAtom).reduce(
    (count, environmentId) =>
      count +
      AsyncResult.getOrElse(
        AsyncResult.map(
          get(serverEnvironment.workflowCounts({ environmentId, input: {} })),
          (counts) => counts.needsYou,
        ),
        () => 0,
      ),
    0,
  ),
).pipe(Atom.withLabel("mobile-factory:workflows-needs-you-count"));
