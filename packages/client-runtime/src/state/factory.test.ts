import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type FactorySources,
  type ServerSettings,
  type TaskState,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { createFactorySourceAtoms } from "./factory.ts";

const here = EnvironmentId.make("here");
const factoryHost = EnvironmentId.make("factory-host");
const off = EnvironmentId.make("off");

const task = (key: string, state: TaskState, workerThreadId?: string) => ({
  key,
  title: key,
  state,
  url: `https://example.test/${key}`,
  workers:
    workerThreadId === undefined
      ? []
      : [
          {
            threadId: ThreadId.make(workerThreadId),
            environmentId: here,
            step: "build/1",
            running: true,
          },
        ],
});

const SOURCES: Record<string, FactorySources> = {
  [factoryHost]: [
    { threadId: ThreadId.make("filer"), environmentId: here, tasks: [task("T3-1", "building")] },
    { threadId: ThreadId.make("finished"), environmentId: here, tasks: [task("T3-2", "done")] },
    { threadId: null, environmentId: factoryHost, tasks: [task("T3-3", "needs-you", "worker")] },
  ],
  [off]: [
    { threadId: ThreadId.make("hidden"), environmentId: here, tasks: [task("T3-4", "building")] },
  ],
};

const key = (threadId: string) => scopedThreadKey(scopeThreadRef(here, ThreadId.make(threadId)));

describe("createFactorySourceAtoms", () => {
  it("reads each thread's state across factories with workflows on", () => {
    const factory = createFactorySourceAtoms({
      connectedEnvironmentIdsAtom: Atom.make([here, factoryHost, off]),
      settingsValueAtom: (environmentId) =>
        Atom.make({ workflowsEnabled: environmentId === factoryHost } as ServerSettings),
      factorySources: ({ environmentId }) =>
        Atom.make(AsyncResult.success(SOURCES[environmentId] ?? [])),
    });
    const registry = AtomRegistry.make();
    const state = (threadId: string) => registry.get(factory.threadStateAtom(key(threadId)));

    expect(state("filer")).toBe("open");
    expect(state("finished")).toBeNull();
    expect(state("worker")).toBe("needs-you");
    expect(state("hidden")).toBeNull();
    expect(registry.get(factory.sourceThreadAtom(key("finished")))?.tasks).toHaveLength(1);
  });
});
