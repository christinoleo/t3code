import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type FactorySources,
  type FactorySourceThread,
  factoryThreadState,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";
import { useConnectedEnvironmentIds } from "../../state/environments";

const NONE: FactorySources = [];

/** Every connected factory's sources: a thread may file into a factory on another machine. */
const sourcesAcross = Atom.family((environmentIdsKey: string) => {
  const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
  return Atom.make(
    (get): ReadonlyMap<string, FactorySourceThread> =>
      new Map(
        environmentIds
          .filter(
            (environmentId) =>
              get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
          )
          .flatMap((environmentId) =>
            AsyncResult.getOrElse(
              get(serverEnvironment.factorySources({ environmentId, input: {} })),
              () => NONE,
            ).map(
              (source) =>
                [
                  scopedThreadKey(scopeThreadRef(source.environmentId, source.threadId)),
                  source,
                ] as const,
            ),
          ),
      ),
  ).pipe(Atom.withLabel(`factory:sources:${environmentIdsKey}`));
});

const threadKeysAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make(
    (get): ReadonlySet<string> => new Set(get(sourcesAcross(environmentIdsKey)).keys()),
  ).pipe(Atom.withLabel(`factory:thread-keys:${environmentIdsKey}`)),
);

const useEnvironmentIdsKey = () => JSON.stringify(useConnectedEnvironmentIds());

function useSourcesAcross() {
  return sourcesAcross(useEnvironmentIdsKey());
}

export function useFactorySourceThread(environmentId: EnvironmentId, threadId: ThreadId) {
  return useAtomValue(
    useSourcesAcross(),
    (sources) => sources.get(scopedThreadKey(scopeThreadRef(environmentId, threadId))) ?? null,
  );
}

export function useFactoryThreadState(environmentId: EnvironmentId, threadId: ThreadId) {
  return useAtomValue(useSourcesAcross(), (sources) =>
    factoryThreadState(sources.get(scopedThreadKey(scopeThreadRef(environmentId, threadId)))),
  );
}

export function useFactoryThreadKeys(): ReadonlySet<string> {
  return useAtomValue(threadKeysAcross(useEnvironmentIdsKey()));
}
