import { useAtomValue } from "@effect/atom-react";
import {
  factoryThreadState,
  type EnvironmentId,
  type FactoryThreadState,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { scopedThreadKey } from "../lib/scopedEntities";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";

const workflowsEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  get(connectedEnvironmentIdsAtom).filter(
    (environmentId) =>
      get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
  ),
).pipe(Atom.withLabel("mobile-factory:workflows-environment-ids"));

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
            : [[scopedThreadKey(source.environmentId, source.threadId), state] as const];
        }),
      ),
    ),
).pipe(Atom.withLabel("mobile-factory:thread-states"));

export function useFactoryThreadState(environmentId: EnvironmentId, threadId: ThreadId) {
  return useAtomValue(
    factoryThreadStatesAtom,
    (states) => states.get(scopedThreadKey(environmentId, threadId)) ?? null,
  );
}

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
