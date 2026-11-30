import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type FactoryQuestion,
  type FactorySources,
  type FactorySourceThread,
  factoryThreadQuestion,
  factoryThreadState,
  type FactoryThreadState,
  type ThreadId,
  unfiledFactoryWorkers,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";
import { useConnectedEnvironmentIds } from "../../state/environments";

const NONE: FactorySources = [];

const connectedSources = Atom.family((environmentIdsKey: string) => {
  const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
  return Atom.make((get): FactorySources =>
    environmentIds
      .filter(
        (environmentId) =>
          get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
      )
      .flatMap((environmentId) =>
        AsyncResult.getOrElse(
          get(serverEnvironment.factorySources({ environmentId, input: {} })),
          () => NONE,
        ),
      ),
  ).pipe(Atom.withLabel(`factory:connected-sources:${environmentIdsKey}`));
});

/** Every connected factory's sources: a thread may file into a factory on another machine. */
const sourcesAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make(
    (get): ReadonlyMap<string, FactorySourceThread> =>
      new Map(
        get(connectedSources(environmentIdsKey)).flatMap((source) =>
          source.threadId === null
            ? []
            : [
                [
                  scopedThreadKey(scopeThreadRef(source.environmentId, source.threadId)),
                  source,
                ] as const,
              ],
        ),
      ),
  ).pipe(Atom.withLabel(`factory:sources:${environmentIdsKey}`)),
);

const threadKeysAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make(
    (get): ReadonlySet<string> => new Set(get(sourcesAcross(environmentIdsKey)).keys()),
  ).pipe(Atom.withLabel(`factory:thread-keys:${environmentIdsKey}`)),
);

const needsYouThreadKeysAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make(
    (get): ReadonlySet<string> =>
      new Set(
        [...get(sourcesAcross(environmentIdsKey))]
          .filter(([, source]) => factoryThreadState(source) === "needs-you")
          .map(([key]) => key),
      ),
  ).pipe(Atom.withLabel(`factory:needs-you-thread-keys:${environmentIdsKey}`)),
);

/** Work no thread filed, by its latest worker, which may run on another machine than the factory. */
const unfiledWorkerStatesAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make(
    (
      get,
    ): ReadonlyMap<
      string,
      { readonly state: FactoryThreadState; readonly question: FactoryQuestion | undefined }
    > =>
      new Map(
        unfiledFactoryWorkers(get(connectedSources(environmentIdsKey))).map(
          ({ worker, state, question }) =>
            [
              scopedThreadKey(scopeThreadRef(worker.environmentId, worker.threadId)),
              { state, question },
            ] as const,
        ),
      ),
  ).pipe(Atom.withLabel(`factory:unfiled-worker-states:${environmentIdsKey}`)),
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
  const environmentIdsKey = useEnvironmentIdsKey();
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const filed = useAtomValue(sourcesAcross(environmentIdsKey), (sources) =>
    factoryThreadState(sources.get(key)),
  );
  const unfiled = useAtomValue(
    unfiledWorkerStatesAcross(environmentIdsKey),
    (states) => states.get(key)?.state ?? null,
  );
  return filed ?? unfiled;
}

export function useFactoryThreadQuestion(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): FactoryQuestion | null {
  const environmentIdsKey = useEnvironmentIdsKey();
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const filed = useAtomValue(sourcesAcross(environmentIdsKey), (sources) =>
    factoryThreadQuestion(sources.get(key)),
  );
  const unfiled = useAtomValue(
    unfiledWorkerStatesAcross(environmentIdsKey),
    (states) => states.get(key)?.question,
  );
  return filed ?? unfiled ?? null;
}

export function useFactoryThreadKeys(): ReadonlySet<string> {
  return useAtomValue(threadKeysAcross(useEnvironmentIdsKey()));
}

export function useFactoryNeedsYouThreadKeys(): ReadonlySet<string> {
  return useAtomValue(needsYouThreadKeysAcross(useEnvironmentIdsKey()));
}

export function useUnfiledFactoryWorkers(): ReadonlyMap<string, unknown> {
  return useAtomValue(unfiledWorkerStatesAcross(useEnvironmentIdsKey()));
}
