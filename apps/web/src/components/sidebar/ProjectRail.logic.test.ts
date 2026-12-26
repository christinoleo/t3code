import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProjectRailTiles,
  nextProjectRailScope,
  railOrderAfterMove,
  resolveProjectRailTileStates,
  threadFilterTarget,
} from "./ProjectRail.logic";

const environmentId = EnvironmentId.make("environment-local");

function group(name: string, memberKeys: readonly string[] = [`physical:${name}`]) {
  return {
    projectKey: `group:${name}`,
    displayName: name,
    memberProjects: memberKeys.map((physicalProjectKey) => ({
      physicalProjectKey,
      workspaceRoot: `/work/${name}`,
    })),
    memberProjectRefs: [{ environmentId, projectId: ProjectId.make(name) }],
  } as unknown as Parameters<typeof buildProjectRailTiles>[0]["groups"][number];
}

const threadGroup = (id: string, name = id) => ({ group: { id, name } });

function tiles(
  groups: readonly ReturnType<typeof group>[],
  threads: Parameters<typeof buildProjectRailTiles>[0]["threads"] = [],
  order: {
    projectOrder?: readonly string[];
    railOrder?: readonly string[];
    selectedKeys?: readonly string[];
  } = {},
) {
  return buildProjectRailTiles({
    groups,
    threads,
    selectedKeys: order.selectedKeys ?? [],
    projectOrder: order.projectOrder ?? [],
    railOrder: order.railOrder ?? [],
  });
}

function thread(projectId: string, overrides: Record<string, unknown> = {}) {
  return {
    environmentId,
    projectId: ProjectId.make(projectId),
    pinnedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    lastVisitedAt: undefined,
    ...overrides,
  } as unknown as Parameters<typeof resolveProjectRailTileStates>[1][number];
}

describe("project rail tiles and order", () => {
  it("lists projects in the manual order, then one tile per thread group by name", () => {
    const groups = [group("a"), group("b"), group("c", ["physical:c1", "physical:c2"])];
    const built = tiles(
      groups,
      [threadGroup("z", "zeta"), threadGroup("al", "alpha"), threadGroup("al", "alpha"), {}],
      {
        projectOrder: ["physical:c2", "physical:a"],
        // A chosen group no thread is in any more keeps a tile, so its filter can be undone.
        selectedKeys: ["thread-group:gone", "group:a"],
      },
    );
    expect(built.map((tile) => tile.key)).toEqual([
      "group:c",
      "group:a",
      "group:b",
      "thread-group:al",
      "thread-group:gone",
      "thread-group:z",
    ]);
  });

  it("drags across projects and thread groups, and keeps the project order in step", () => {
    const groups = [group("a"), group("b", ["physical:b1", "physical:b2"])];
    const built = tiles(groups, [threadGroup("ops")]);
    const moved = railOrderAfterMove(built, "thread-group:ops", "group:a");
    expect(moved).toEqual({
      railOrder: ["thread-group:ops", "group:a", "group:b"],
      projectOrder: ["physical:a", "physical:b1", "physical:b2"],
    });
    expect(railOrderAfterMove(built, "group:a", "group:a")).toBeNull();

    // A tile the rail order never saw keeps its place after the ordered ones.
    const reread = tiles([...groups, group("c")], [threadGroup("ops"), threadGroup("new")], {
      railOrder: moved!.railOrder,
    });
    expect(reread.map((tile) => tile.key)).toEqual([
      "thread-group:ops",
      "group:a",
      "group:b",
      "group:c",
      "thread-group:new",
    ]);
  });
});

describe("nextProjectRailScope", () => {
  it.each([
    { current: [], key: "a", additive: false, next: ["a"] },
    { current: ["a"], key: "a", additive: false, next: [] },
    { current: ["a", "b"], key: "a", additive: false, next: ["a"] },
    { current: ["a"], key: "b", additive: true, next: ["a", "b"] },
    { current: ["a", "b"], key: "a", additive: true, next: ["b"] },
  ])("$current + $key (additive: $additive) shows $next", ({ current, key, additive, next }) => {
    expect(nextProjectRailScope(current, key, additive)).toEqual(next);
  });
});

describe("resolveProjectRailTileStates", () => {
  it("marks a project idle only when every thread is settled or still snoozed", () => {
    const now = "2026-11-14T12:00:00.000Z";
    const states = resolveProjectRailTileStates(
      tiles([group("settled"), group("snoozed"), group("woke"), group("live"), group("empty")]),
      [
        thread("settled", { settledOverride: "settled" }),
        thread("snoozed", { snoozedUntil: "2026-11-15T00:00:00.000Z" }),
        thread("woke", { snoozedUntil: "2026-11-14T00:00:00.000Z" }),
        thread("live"),
      ],
      now,
    );
    expect(Object.fromEntries([...states].map(([key, state]) => [key, state.idle]))).toEqual({
      "group:settled": true,
      "group:snoozed": true,
      "group:woke": false,
      "group:live": false,
      "group:empty": true,
    });
  });

  it("keeps a project that needs you off the idle list", () => {
    const states = resolveProjectRailTileStates(
      tiles([group("asks")]),
      [thread("asks", { settledOverride: "settled", hasPendingApprovals: true })],
      "2026-11-14T12:00:00.000Z",
    );
    expect(states.get("group:asks")).toEqual({ dot: "attention", idle: false });
  });

  it("counts a grouped thread in its project and in its group", () => {
    const threads = [
      thread("a", { group: { id: "ops", name: "ops" }, hasPendingApprovals: true }),
      thread("b", { settledOverride: "settled" }),
      thread("b", { group: { id: "docs", name: "docs" }, settledOverride: "settled" }),
    ];
    const states = resolveProjectRailTileStates(
      tiles([group("a"), group("b")], threads),
      threads,
      "2026-11-14T12:00:00.000Z",
    );
    expect(Object.fromEntries(states)).toEqual({
      "group:a": { dot: "attention", idle: false },
      "group:b": { dot: null, idle: true },
      "thread-group:docs": { dot: null, idle: true },
      "thread-group:ops": { dot: "attention", idle: false },
    });
  });
});

describe("thread filter target", () => {
  const projectGroup = { projectKey: "group:a", displayName: "Alpha", archived: false };
  it("filters an ungrouped thread by its project and a grouped one by its group", () => {
    expect(threadFilterTarget({}, projectGroup)).toEqual({ key: "group:a", label: "Alpha" });
    expect(threadFilterTarget(threadGroup("ops", "Ops"), projectGroup)).toEqual({
      key: "thread-group:ops",
      label: "Ops",
    });
    expect(threadFilterTarget({ group: null }, { ...projectGroup, archived: true })).toBeNull();
  });
});
