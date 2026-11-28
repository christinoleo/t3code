import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  type FactorySources,
  factoryThreadState,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { useEnvironmentQuerySelector } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useConnectedEnvironmentIds } from "../../state/environments";

const NONE: FactorySources = [];

const sourcesAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.factorySources({ environmentId, input: {} });

function useSourcesAtomIfWorkflowsEnabled(environmentId: EnvironmentId) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return settings?.workflowsEnabled === true ? sourcesAtom(environmentId) : null;
}

export function useFactorySourceThread(environmentId: EnvironmentId, threadId: ThreadId) {
  return useEnvironmentQuerySelector(
    useSourcesAtomIfWorkflowsEnabled(environmentId),
    (result) =>
      AsyncResult.getOrElse(result, () => NONE).find((source) => source.threadId === threadId) ??
      null,
  );
}

export function useFactoryThreadState(environmentId: EnvironmentId, threadId: ThreadId) {
  return useEnvironmentQuerySelector(useSourcesAtomIfWorkflowsEnabled(environmentId), (result) =>
    factoryThreadState(
      AsyncResult.getOrElse(result, () => NONE),
      threadId,
    ),
  );
}

const openThreadKeysAcross = Atom.family((environmentIdsKey: string) => {
  const environmentIds = JSON.parse(environmentIdsKey) as EnvironmentId[];
  return Atom.make(
    (get): ReadonlySet<string> =>
      new Set(
        environmentIds
          .filter(
            (environmentId) =>
              get(serverEnvironment.settingsValueAtom(environmentId))?.workflowsEnabled === true,
          )
          .flatMap((environmentId) =>
            AsyncResult.getOrElse(get(sourcesAtom(environmentId)), () => NONE).map((source) =>
              scopedThreadKey(scopeThreadRef(environmentId, source.threadId)),
            ),
          ),
      ),
  ).pipe(Atom.withLabel(`factory:open-thread-keys:${environmentIdsKey}`));
});

export function useFactoryThreadKeys(): ReadonlySet<string> {
  return useAtomValue(openThreadKeysAcross(JSON.stringify(useConnectedEnvironmentIds())));
}
