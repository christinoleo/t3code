import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  threadGroupIdOfScopeKey,
  threadGroupScopeKey,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderItemsByPreferredIds, resolveSidebarFolderDot } from "../Sidebar.logic";

export type ProjectRailDot = ReturnType<typeof resolveSidebarFolderDot>;

type RailGroup = Pick<
  SidebarProjectSnapshot,
  "projectKey" | "memberProjects" | "memberProjectRefs"
>;

type RailThread = Parameters<typeof resolveSidebarFolderDot>[0][number] &
  ThreadSnoozeShell &
  Pick<
    EnvironmentThreadShell,
    "environmentId" | "projectId" | "pinnedAt" | "settledOverride" | "snoozedUntil" | "group"
  >;

export type ProjectRailTile<TGroup extends RailGroup = SidebarProjectSnapshot> =
  | { readonly kind: "project"; readonly key: string; readonly group: TGroup }
  | { readonly kind: "thread-group"; readonly key: string; readonly threadGroup: ThreadGroup };

/**
 * Project tiles in the manual project order, then a tile per thread group, then
 * the rail's own order over both, so a tile stays where it was dragged whatever
 * the sidebar sort is. Tiles the rail order never saw keep their place after it.
 */
export function buildProjectRailTiles<TGroup extends RailGroup>(input: {
  readonly groups: readonly TGroup[];
  readonly threads: readonly Pick<RailThread, "group">[];
  /** A chosen thread group keeps its tile while no thread is in it, so it can be unchosen. */
  readonly selectedKeys: readonly string[];
  readonly projectOrder: readonly string[];
  readonly railOrder: readonly string[];
}): ProjectRailTile<TGroup>[] {
  const projectTiles = orderItemsByPreferredIds({
    items: input.groups,
    preferredIds: input.projectOrder,
    getId: (group) => group.projectKey,
    getPreferenceIds: (group) => [
      ...group.memberProjects.map((member) => member.physicalProjectKey),
      ...group.memberProjects.map((member) => legacyProjectCwdPreferenceKey(member.workspaceRoot)),
    ],
  }).map((group): ProjectRailTile<TGroup> => ({ kind: "project", key: group.projectKey, group }));
  const threadGroups = new Map<string, ThreadGroup>();
  for (const thread of input.threads) {
    if (thread.group && !threadGroups.has(thread.group.id)) {
      threadGroups.set(thread.group.id, thread.group);
    }
  }
  const groupTiles = [...threadGroups.values()].map(
    (threadGroup): Extract<ProjectRailTile, { kind: "thread-group" }> => ({
      kind: "thread-group",
      key: threadGroupScopeKey(threadGroup.id),
      threadGroup,
    }),
  );
  const shownKeys = new Set(groupTiles.map((tile) => tile.key));
  for (const key of input.selectedKeys) {
    const id = threadGroupIdOfScopeKey(key);
    if (id === null || shownKeys.has(key)) continue;
    groupTiles.push({ kind: "thread-group", key, threadGroup: { id, name: id } });
  }
  return orderItemsByPreferredIds({
    items: [
      ...projectTiles,
      ...groupTiles.toSorted((left, right) =>
        left.threadGroup.name.localeCompare(right.threadGroup.name),
      ),
    ],
    preferredIds: input.railOrder,
    getId: (tile) => tile.key,
  });
}

/**
 * The rail order and the manual project order after `activeKey` is dropped
 * onto `overKey`'s place. The project order follows so the rest of the app
 * keeps reading the same order of projects.
 */
export function railOrderAfterMove(
  tiles: readonly ProjectRailTile<RailGroup>[],
  activeKey: string,
  overKey: string,
): { readonly railOrder: string[]; readonly projectOrder: string[] } | null {
  const from = tiles.findIndex((tile) => tile.key === activeKey);
  const to = tiles.findIndex((tile) => tile.key === overKey);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...tiles];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return {
    railOrder: next.map((tile) => tile.key),
    projectOrder: next.flatMap((tile) =>
      tile.kind === "project"
        ? tile.group.memberProjects.map((member) => member.physicalProjectKey)
        : [],
    ),
  };
}

/**
 * A plain click shows only that tile, or every tile when it was already
 * the only one shown. An additive click adds or removes it.
 */
export function nextProjectRailScope(
  current: readonly string[],
  key: string,
  additive: boolean,
): string[] {
  if (additive) {
    return current.includes(key)
      ? current.filter((candidate) => candidate !== key)
      : [...current, key];
  }
  return current.length === 1 && current[0] === key ? [] : [key];
}

export interface ProjectRailTileState {
  readonly dot: ProjectRailDot;
  /** No thread outside the settled and snoozed shelves, and nothing to show on the dot. */
  readonly idle: boolean;
}

/** A project tile holds every thread of its project; a thread group tile holds the group's threads. */
export function resolveProjectRailTileStates(
  tiles: readonly ProjectRailTile<RailGroup>[],
  threads: readonly RailThread[],
  now: string,
): Map<string, ProjectRailTileState> {
  const tileKeyByProject = new Map<string, string>();
  for (const tile of tiles) {
    if (tile.kind !== "project") continue;
    for (const ref of tile.group.memberProjectRefs) {
      tileKeyByProject.set(`${ref.environmentId}:${ref.projectId}`, tile.key);
    }
  }
  const threadsByTile = new Map<string, RailThread[]>();
  const add = (key: string | undefined, thread: RailThread) => {
    if (key === undefined) return;
    const list = threadsByTile.get(key);
    if (list) list.push(thread);
    else threadsByTile.set(key, [thread]);
  };
  for (const thread of threads) {
    add(tileKeyByProject.get(`${thread.environmentId}:${thread.projectId}`), thread);
    if (thread.group) add(threadGroupScopeKey(thread.group.id), thread);
  }
  const states = new Map<string, ProjectRailTileState>();
  for (const tile of tiles) {
    const tileThreads = threadsByTile.get(tile.key) ?? [];
    const dot = resolveSidebarFolderDot(tileThreads);
    const live = tileThreads.some(
      (thread) =>
        thread.pinnedAt != null ||
        (thread.settledOverride !== "settled" && !effectiveSnoozed(thread, { now })),
    );
    states.set(tile.key, { dot, idle: dot === null && !live });
  }
  return states;
}

/** What "Filter by" on a thread picks: its thread group when it has one, else its project unless archived. */
export function threadFilterTarget(
  thread: { readonly group?: ThreadGroup | null | undefined },
  projectGroup: Pick<SidebarProjectSnapshot, "projectKey" | "displayName" | "archived"> | null,
): { readonly key: string; readonly label: string } | null {
  if (thread.group) {
    return { key: threadGroupScopeKey(thread.group.id), label: thread.group.name };
  }
  if (projectGroup === null || projectGroup.archived) return null;
  return { key: projectGroup.projectKey, label: projectGroup.displayName };
}
