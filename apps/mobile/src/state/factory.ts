import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createFactorySourceAtoms } from "@t3tools/client-runtime/state/factory";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";

const factory = createFactorySourceAtoms({
  connectedEnvironmentIdsAtom,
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
