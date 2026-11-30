import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type FactorySources,
  type FactorySourceThread,
  factoryThreadState,
  type FactoryThreadState,
  type ScopedThreadRef,
  type ThreadId,
  unfiledFactoryWorkers,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";
import { useConnectedEnvironmentIds } from "../../state/environments";

const NONE: FactorySources = [];

const connectedFactories = Atom.family((environmentIdsKey: string) => {
  const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
  return Atom.make((get) =>
    environmentIds
      .filter(
        (environmentId) =>
          get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
      )
      .map((environmentId) => ({
        environmentId,
        sources: AsyncResult.getOrElse(
          get(serverEnvironment.factorySources({ environmentId, input: {} })),
          () => NONE,
        ),
      })),
  ).pipe(Atom.withLabel(`factory:connected-factories:${environmentIdsKey}`));
});

const connectedSources = Atom.family((environmentIdsKey: string) =>
  Atom.make((get): FactorySources =>
    get(connectedFactories(environmentIdsKey)).flatMap((factory) => factory.sources),
  ).pipe(Atom.withLabel(`factory:connected-sources:${environmentIdsKey}`)),
);

export interface FactoryQuestion {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}

const questionsAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make((get) => {
    const byThread = new Map<string, FactoryQuestion>();
    const byTask = new Map<string, FactoryQuestion>();
    for (const { environmentId, sources } of get(connectedFactories(environmentIdsKey))) {
      for (const source of sources) {
        for (const task of source.tasks) {
          if (task.state !== "needs-you" || task.runId === undefined) continue;
          const question = { environmentId, runId: task.runId };
          byTask.set(task.url, question);
          if (source.threadId === null) continue;
          const key = scopedThreadKey(scopeThreadRef(source.environmentId, source.threadId));
          if (!byThread.has(key)) byThread.set(key, question);
        }
      }
    }
    return { byThread, byTask };
  }).pipe(Atom.withLabel(`factory:questions:${environmentIdsKey}`)),
);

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
    (get): ReadonlyMap<string, FactoryThreadState> =>
      new Map(
        unfiledFactoryWorkers(get(connectedSources(environmentIdsKey))).map(
          ({ worker, state }) =>
            [
              scopedThreadKey(scopeThreadRef(worker.environmentId, worker.threadId)),
              state,
            ] as const,
        ),
      ),
  ).pipe(Atom.withLabel(`factory:unfiled-worker-states:${environmentIdsKey}`)),
);

const useEnvironmentIdsKey = () => JSON.stringify(useConnectedEnvironmentIds());

export function useFactoryThreadQuestion(environmentId: EnvironmentId, threadId: ThreadId) {
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  return useAtomValue(
    questionsAcross(useEnvironmentIdsKey()),
    (questions) => questions.byThread.get(key) ?? null,
  );
}

export function useFactoryTaskQuestion(url: string) {
  return useAtomValue(
    questionsAcross(useEnvironmentIdsKey()),
    (questions) => questions.byTask.get(url) ?? null,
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
    (states) => states.get(key) ?? null,
  );
  return filed ?? unfiled;
}

export function useFiledFactoryWork(threadRef: ScopedThreadRef | null) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useAtomValue(threadKeysAcross(useEnvironmentIdsKey()), (keys) =>
    key === null ? false : keys.has(key),
  );
}

export function useFactoryThreadKeys(): ReadonlySet<string> {
  return useAtomValue(threadKeysAcross(useEnvironmentIdsKey()));
}

export function useFactoryNeedsYouThreadKeys(): ReadonlySet<string> {
  return useAtomValue(needsYouThreadKeysAcross(useEnvironmentIdsKey()));
}

export function useUnfiledFactoryWorkerStates(): ReadonlyMap<string, FactoryThreadState> {
  return useAtomValue(unfiledWorkerStatesAcross(useEnvironmentIdsKey()));
}

export function useOpenFactoryQuestion() {
  const navigate = useNavigate();
  return (question: FactoryQuestion) =>
    void navigate({
      to: "/workflows",
      search: { env: question.environmentId, run: question.runId },
    });
}
