import { describe, expect, it } from "@effect/vitest";

import { EnvironmentId, ThreadId } from "./baseSchemas.ts";
import {
  factoryThreadState,
  type FactorySources,
  type TaskState,
  unfiledFactoryWorkers,
} from "./factory.ts";

const worker = (threadId: string, step: string) => ({
  threadId: ThreadId.make(threadId),
  environmentId: EnvironmentId.make("env"),
  step,
  running: false,
});

const task = (key: string, state: TaskState, workers: string[]) => ({
  key,
  title: key,
  state,
  url: `https://example.test/${key}`,
  workers: workers.map((threadId, index) => worker(threadId, `step/${index + 1}`)),
});

describe("unfiledFactoryWorkers", () => {
  it("lists each unfiled task's latest worker with whether it needs you", () => {
    const sources: FactorySources = [
      {
        threadId: ThreadId.make("filer"),
        environmentId: EnvironmentId.make("env"),
        tasks: [task("T3-1", "building", ["filed-worker"])],
      },
      {
        threadId: null,
        environmentId: EnvironmentId.make("env"),
        tasks: [
          task("T3-2", "needs-you", ["old-build", "review"]),
          task("T3-3", "building", ["build"]),
          task("T3-4", "building", []),
        ],
      },
    ];
    expect(
      unfiledFactoryWorkers(sources).map(({ worker, state }) => [worker.threadId, state]),
    ).toEqual([
      ["review", "needs-you"],
      ["build", "open"],
    ]);
  });
});

describe("factoryThreadState", () => {
  const filed = (...states: TaskState[]) => ({
    threadId: ThreadId.make("filer"),
    environmentId: EnvironmentId.make("env"),
    tasks: states.map((state, index) => task(`T3-${index + 1}`, state, [])),
  });

  it("shows nothing once every task the thread filed is closed", () => {
    expect(factoryThreadState(filed("done", "dropped"))).toBeNull();
  });

  it("shows the open tasks' state, ignoring closed ones", () => {
    expect(factoryThreadState(filed("done", "building"))).toBe("open");
    expect(factoryThreadState(filed("done", "needs-you", "reviewing"))).toBe("needs-you");
  });
});
