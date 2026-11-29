import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createFactorySourceAtoms } from "@t3tools/client-runtime/state/factory";
import type { EnvironmentId, FactoryThreadState, ThreadId } from "@t3tools/contracts";

import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

const factory = createFactorySourceAtoms({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  factorySources: serverEnvironment.factorySources,
});

const threadKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  scopedThreadKey(scopeThreadRef(environmentId, threadId));

export function useFactorySourceThread(environmentId: EnvironmentId, threadId: ThreadId) {
  return useAtomValue(factory.sourceThreadAtom(threadKey(environmentId, threadId)));
}

export function useFactoryThreadState(environmentId: EnvironmentId, threadId: ThreadId) {
  return useAtomValue(factory.threadStateAtom(threadKey(environmentId, threadId)));
}

export function useFactoryThreadKeys(): ReadonlySet<string> {
  return useAtomValue(factory.threadKeysAtom);
}

export function useUnfiledFactoryWorkerStates(): ReadonlyMap<string, FactoryThreadState> {
  return useAtomValue(factory.unfiledWorkerStatesAtom);
}
