import {
  type EnvironmentId,
  type FactorySources,
  type FactorySourceTask,
  type FactorySourceThread,
  factoryThreadState,
  type FactoryThreadState,
  type ServerSettings,
  TASK_STATES,
  unfiledFactoryWorkers,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";

const NONE: FactorySources = [];

/** Every connected factory's sources: a thread may file into a factory on another machine. */
export function createFactorySourceAtoms<E>(options: {
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly settingsValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerSettings | null>;
  readonly factorySources: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<FactorySources, E>>;
}) {
  const connectedSourcesAtom = Atom.make((get): FactorySources =>
    get(options.connectedEnvironmentIdsAtom)
      .filter(
        (environmentId) => get(options.settingsValueAtom(environmentId))?.workflowsEnabled === true,
      )
      .flatMap((environmentId) =>
        AsyncResult.getOrElse(
          get(options.factorySources({ environmentId, input: {} })),
          () => NONE,
        ),
      ),
  ).pipe(Atom.withLabel("factory:connected-sources"));

  /** By the filing thread's scoped key. */
  const sourcesAtom = Atom.make(
    (get): ReadonlyMap<string, FactorySourceThread> =>
      new Map(
        get(connectedSourcesAtom).flatMap((source) =>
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
  ).pipe(Atom.withLabel("factory:sources"));

  const threadKeysAtom = Atom.make(
    (get): ReadonlySet<string> => new Set(get(sourcesAtom).keys()),
  ).pipe(Atom.withLabel("factory:thread-keys"));

  /** Work no thread filed, by its latest worker, which may run on another machine than the factory. */
  const unfiledWorkerStatesAtom = Atom.make(
    (get): ReadonlyMap<string, FactoryThreadState> =>
      new Map(
        unfiledFactoryWorkers(get(connectedSourcesAtom)).map(
          ({ worker, state }) =>
            [
              scopedThreadKey(scopeThreadRef(worker.environmentId, worker.threadId)),
              state,
            ] as const,
        ),
      ),
  ).pipe(Atom.withLabel("factory:unfiled-worker-states"));

  const sourceThreadAtom = Atom.family((threadKey: string) =>
    Atom.make((get) => get(sourcesAtom).get(threadKey) ?? null).pipe(
      Atom.withLabel(`factory:source-thread:${threadKey}`),
    ),
  );

  /** What a thread's row shows: the work it filed, else the unfiled work it runs. */
  const threadStateAtom = Atom.family((threadKey: string) =>
    Atom.make(
      (get): FactoryThreadState | null =>
        factoryThreadState(get(sourcesAtom).get(threadKey)) ??
        get(unfiledWorkerStatesAtom).get(threadKey) ??
        null,
    ).pipe(Atom.withLabel(`factory:thread-state:${threadKey}`)),
  );

  return { sourcesAtom, threadKeysAtom, unfiledWorkerStatesAtom, sourceThreadAtom, threadStateAtom };
}

/** A Factory section's groups: open work first, then what finished, which starts collapsed. */
export const groupFactoryTasks = (tasks: ReadonlyArray<FactorySourceTask>) => ({
  open: tasks.filter((task) => TASK_STATES[task.state].category === "open"),
  finished: tasks.filter((task) => TASK_STATES[task.state].category === "closed"),
});

export const factoryPullRequestNumber = (url: string) => {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return number === undefined ? null : `#${number}`;
};
