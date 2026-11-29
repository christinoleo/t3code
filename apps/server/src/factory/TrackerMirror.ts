import {
  type IssueDetail,
  type IssueRef,
  type IssueRelationRef,
  type IssueRelationsInput,
  type IssueRelationTarget,
  type IssueSummary,
  TASK_STATES,
  TASK_TRACKER_KIND,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { IssueService } from "../issue/IssueService.ts";
import { store } from "../workflows/stepServices.ts";
import type { FactoryProject } from "./FactorySettings.ts";
import {
  displayKey,
  type FactoryTasks,
  type Task,
  type TaskEntry,
  type TaskId,
} from "./FactoryTasks.ts";
import { authorOfIssue } from "./issueSource.ts";
import { isOpen } from "./taskModel.ts";

export type MirrorIssues = Pick<
  IssueService["Service"],
  "list" | "detail" | "comment" | "update" | "setState"
>;

const FACTORY_AUTHOR_MARK = "<!-- t3-factory -->";
const STATE_LABEL_PREFIX = "factory/";

const Seen = Schema.Struct({
  wasOpen: Schema.Boolean,
  commentsAfter: Schema.String,
  updatedAt: Schema.optional(Schema.String),
});
const LISTED = 100;
const seenOf = (task: Task) => store.entry(`factory/mirror/${task.id}`, Seen);
/** The links between mirrored tasks that the store and the tracker last agreed on, as keys. */
const Links = Schema.Struct({
  parent: Schema.NullOr(Schema.String),
  blockedBy: Schema.Array(Schema.String),
});
type Links = typeof Links.Type;
const NO_LINKS: Links = { parent: null, blockedBy: [] };
const linksOf = (task: Task) => store.entry(`factory/mirror/${task.id}/links`, Links);
const judgedOf = (scope: string, issue: IssueSummary) =>
  store.entry(
    `factory/intake/${scope}/${issue.tracker} ${issue.host} ${issue.scope} ${issue.key}`,
    Schema.String,
  );

const time = (iso: string) => Date.parse(iso);

type Mirrored = Task & { readonly external: NonNullable<Task["external"]> };

const sameTracker = (a: IssueRef, b: Pick<IssueRef, "tracker" | "host">) =>
  a.tracker === b.tracker && (a.host ?? null) === (b.host ?? null);
const sameIssue = (a: IssueRef, b: Pick<IssueRef, "tracker" | "host" | "scope" | "key">) =>
  sameTracker(a, b) && a.scope === b.scope && a.key === b.key;

const mirroredTasks = Effect.fnUntraced(function* (tasks: FactoryTasks["Service"], scope: string) {
  const { items } = yield* tasks.list({ scope, state: "all", limit: 100_000 });
  return items.filter((task): task is Mirrored => task.external !== null);
});

const logFailureAndContinue = (what: string, about: Record<string, unknown>) =>
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(`factory could not ${what}`, { ...about, cause }),
  );

const trackerCanMove = (task: Task) => task.state !== "done";

const latestComment = (detail: IssueDetail) =>
  detail.comments.reduce(
    (latest, comment) => (time(comment.createdAt) > time(latest) ? comment.createdAt : latest),
    detail.createdAt,
  );

export const intake = Effect.fn("TrackerMirror.intake")(function* (
  tasks: FactoryTasks["Service"],
  issues: MirrorIssues,
  project: FactoryProject,
) {
  const label = project.settings.intake.trackerLabel;
  const since = project.settings.enabledAt;
  if (label === null || since === null) return;
  const listed = yield* issues.list({
    projectId: project.id,
    state: "open",
    labels: [label],
    limit: LISTED,
    sort: "updated",
  });
  const mirrored = [...(yield* mirroredTasks(tasks, project.scope))];
  for (const issue of listed.entries) {
    // A label added later bumps the issue's update time, so an older one was labelled before.
    if (issue.tracker === TASK_TRACKER_KIND || time(issue.updatedAt) < time(since)) continue;
    if (mirrored.some((task) => sameIssue(task.external.ref, issue))) continue;
    const judged = judgedOf(project.scope, issue);
    if (Option.getOrUndefined(yield* judged.get) === issue.updatedAt) continue;
    yield* Effect.gen(function* () {
      const ref: IssueRef = {
        projectId: project.id,
        tracker: issue.tracker,
        host: issue.host,
        scope: issue.scope,
        key: issue.key,
      };
      // The cache may predate the label the listing just showed.
      const detail = yield* issues.detail({ ...ref, refresh: true });
      const labelled = detail.events.findLast(
        (event) => event.kind === "labeled" && event.detail?.toLowerCase() === label.toLowerCase(),
      );
      if (labelled !== undefined && time(labelled.createdAt) >= time(since)) {
        const task = yield* tasks.create(
          {
            scope: project.scope,
            title: detail.title,
            body: detail.body,
            external: { ref, url: detail.url },
          },
          authorOfIssue(detail),
        );
        yield* seenOf(task).set({
          wasOpen: true,
          commentsAfter: latestComment(detail),
          updatedAt: detail.updatedAt,
        });
        const created: Mirrored = { ...task, external: { ref, url: detail.url } };
        yield* importLinks(tasks, created, detail, mirrored);
        // Their own issues list the new task as parent or blocker, which a full read takes in.
        for (const other of linkedFrom(detail, ref, mirrored)) {
          const seen = seenOf(other);
          const was = Option.getOrUndefined(yield* seen.get);
          if (was !== undefined) yield* seen.set({ ...was, updatedAt: undefined });
        }
        mirrored.push(created);
      }
      yield* judged.set(issue.updatedAt);
    }).pipe(logFailureAndContinue("file an issue", { issue: issue.url }));
  }
});

export const reconcile = Effect.fn("TrackerMirror.reconcile")(function* (
  tasks: FactoryTasks["Service"],
  issues: MirrorIssues,
  project: FactoryProject,
) {
  const mirrored = yield* mirroredTasks(tasks, project.scope);
  const watched = mirrored.filter(trackerCanMove);
  if (watched.length === 0) return;
  const listed = yield* issues.list({
    projectId: project.id,
    state: "all",
    limit: LISTED,
    sort: "updated",
  });
  // Dropped tasks pile up, so only an issue the listing shows as changed gets a full read.
  const unchanged = (ref: IssueRef, seenAt: string | undefined) => {
    if (seenAt === undefined) return false;
    const inScope = listed.entries.filter(
      (entry) => sameTracker(entry, ref) && entry.scope === ref.scope,
    );
    const found = inScope.find((entry) => entry.key === ref.key);
    if (found !== undefined) return found.updatedAt === seenAt;
    // Missing from a full page means a hundred issues changed after it, all later than `seenAt`
    // if it changed too.
    return (
      inScope.length >= LISTED &&
      Math.min(...inScope.map((entry) => time(entry.updatedAt))) <= time(seenAt)
    );
  };
  for (const task of watched) {
    yield* Effect.gen(function* () {
      const seenEntry = seenOf(task);
      const seen: typeof Seen.Type = Option.getOrElse(yield* seenEntry.get, () => ({
        wasOpen: true,
        commentsAfter: task.createdAt,
      }));
      if (unchanged(task.external.ref, seen.updatedAt)) return;
      const detail = yield* issues.detail(task.external.ref);
      const by = { kind: "tracker", url: task.external.url } as const;
      const open = detail.state.category === "open";
      let state = task.state;
      if (seen.wasOpen && !open && isOpen(state)) {
        state = (yield* tasks.transition(task.id, "dropped", by, "Its issue was closed.")).state;
      } else if (!seen.wasOpen && open && state === "dropped") {
        state = (yield* tasks.transition(task.id, "ready", by, "Its issue was reopened.")).state;
      }
      if (isOpen(state)) yield* importLinks(tasks, task, detail, mirrored);
      const fresh = detail.comments
        .filter((comment) => time(comment.createdAt) > time(seen.commentsAfter))
        .toSorted((a, b) => time(a.createdAt) - time(b.createdAt));
      for (const comment of fresh) {
        if (!isOpen(state) || comment.body.includes(FACTORY_AUTHOR_MARK)) continue;
        // A copied comment can answer Needs you, so only the signed-in account's own count.
        if (detail.viewer === null || comment.author?.login !== detail.viewer) continue;
        yield* tasks.comment(task.id, comment.body, {
          kind: "tracker",
          url: comment.url ?? task.external.url,
        });
      }
      yield* seenEntry.set({
        wasOpen: open,
        commentsAfter: fresh.at(-1)?.createdAt ?? seen.commentsAfter,
        updatedAt: detail.updatedAt,
      });
    }).pipe(logFailureAndContinue("read a mirrored issue", { task: task.id }));
  }
});

const commentFor = (task: Task, entry: TaskEntry): string | null => {
  if (entry.by.kind === "tracker") return null;
  switch (entry.type) {
    case "state": {
      const reason = entry.reason === null ? "" : `\n\n${entry.reason}`;
      const reply = entry.to === "needs-you" ? "\n\nReply here to answer." : "";
      return `**${displayKey(task)}** is now ${TASK_STATES[entry.to].name}.${reason}${reply}`;
    }
    case "decision":
      return `**Decided:** ${entry.decision.what}\n\n**Why:** ${entry.decision.why}\n\n**Instead of:** ${entry.decision.alternative}`;
    case "comment":
      return entry.body;
    case "attempt":
      return null;
  }
};

// GitHub spells a reason `not-planned`, the task states `not planned`.
const sameReason = (a: string | undefined, b: string) =>
  a !== undefined && a.toLowerCase().replaceAll(/[\s_-]+/g, " ") === b;

const issueStateFor = (task: Task, detail: IssueDetail, reopenable: boolean) => {
  const wanted = TASK_STATES[task.state];
  if (wanted.category === detail.state.category) return undefined;
  if (wanted.category === "open") {
    return reopenable ? detail.states.find((state) => state.category === "open") : undefined;
  }
  return detail.states.find(
    (state) => state.category === "closed" && sameReason(state.closeReason, wanted.closeReason),
  );
};

const issueMove = Effect.fnUntraced(function* (task: Task, detail: IssueDetail) {
  const seen = seenOf(task);
  const was = Option.getOrUndefined(yield* seen.get);
  const reopenable = was?.wasOpen === false;
  const state = issueStateFor(task, detail, reopenable);
  if (state === undefined) return undefined;
  const recordOwnMove = seen.set({
    commentsAfter: task.createdAt,
    ...was,
    wasOpen: state.category === "open",
  });
  return { state, recordOwnMove };
});

const issueKey = (ref: Pick<IssueRef, "scope" | "key">) => `${ref.scope} ${ref.key}`;

const sameTrackerTasks = (ref: IssueRef, mirrored: ReadonlyArray<Mirrored>) =>
  new Map(
    mirrored
      .filter((found) => sameTracker(found.external.ref, ref))
      .map((found) => [issueKey(found.external.ref), found] as const),
  );

const linkable = (detail: IssueDetail) =>
  detail.capabilities.relations === true ? detail.relations : undefined;

const shownLinks = (
  ref: IssueRef,
  shown: NonNullable<IssueDetail["relations"]>,
  tasksByKey: ReadonlyMap<string, Mirrored>,
): Links => {
  const own = issueKey(ref);
  const keys = (targets: ReadonlyArray<IssueRelationTarget>) =>
    targets.map(issueKey).filter((key) => key !== own && tasksByKey.has(key));
  return {
    parent: keys(shown.parent === null ? [] : [shown.parent])[0] ?? null,
    blockedBy: keys(shown.blockedBy),
  };
};

const storedLinks = Effect.fnUntraced(function* (tasks: FactoryTasks["Service"], task: Mirrored) {
  const stored = yield* tasks.relations(task.id);
  const keyOf = (related: Task) =>
    related.external === null || !sameTracker(related.external.ref, task.external.ref)
      ? []
      : [issueKey(related.external.ref)];
  const links: Links = {
    parent: (stored.parent === null ? [] : keyOf(stored.parent))[0] ?? null,
    blockedBy: stored.blockedBy.flatMap(keyOf),
  };
  return { stored, links };
});

const linkedFrom = (detail: IssueDetail, ref: IssueRef, mirrored: ReadonlyArray<Mirrored>) => {
  const shown = linkable(detail);
  if (shown === undefined) return [];
  const tasksByKey = sameTrackerTasks(ref, mirrored);
  return [...shown.children, ...shown.blocking].flatMap(
    (target) => tasksByKey.get(issueKey(target)) ?? [],
  );
};

/**
 * Links between mirrored tasks are synced three ways against the last agreed set, so a link
 * made on either side is kept and only a link removed on one side is removed on the other.
 */
const importLinks = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  task: Mirrored,
  detail: IssueDetail,
  mirrored: ReadonlyArray<Mirrored>,
) {
  const relations = linkable(detail);
  if (relations === undefined) return;
  const tasksByKey = sameTrackerTasks(task.external.ref, mirrored);
  const entry = linksOf(task);
  const last = Option.getOrElse(yield* entry.get, () => NO_LINKS);
  const shown = shownLinks(task.external.ref, relations, tasksByKey);
  const { stored } = yield* storedLinks(tasks, task);
  const idsOf = (keys: ReadonlyArray<string>) =>
    keys.flatMap((key) => tasksByKey.get(key)?.id ?? []);
  const removed = idsOf(last.blockedBy.filter((key) => !shown.blockedBy.includes(key)));
  const added = idsOf(shown.blockedBy.filter((key) => !last.blockedBy.includes(key)));
  const before = stored.blockedBy.map((blocker) => blocker.id);
  const blockedBy: ReadonlyArray<TaskId> = [
    ...before.filter((id) => !removed.includes(id)),
    ...added.filter((id) => !before.includes(id)),
  ];
  const parent =
    shown.parent === last.parent
      ? undefined
      : (idsOf(shown.parent === null ? [] : [shown.parent])[0] ?? null);
  const blockersMoved =
    blockedBy.length !== before.length || blockedBy.some((id) => !before.includes(id));
  const parentMoved = parent !== undefined && parent !== (stored.parent?.id ?? null);
  if (blockersMoved || parentMoved) {
    // A link the store refuses, such as one closing a loop, is agreed as absent, so the next
    // send takes it off the tracker instead of this read failing every tick.
    yield* tasks
      .update(
        task.id,
        { ...(blockersMoved ? { blockedBy } : {}), ...(parentMoved ? { parent } : {}) },
        { kind: "tracker", url: task.external.url },
      )
      .pipe(
        Effect.catchTags({
          TaskInvalidError: (refused) =>
            Effect.logWarning("factory refused a tracker link", { task: task.id, refused }),
        }),
      );
  }
  yield* entry.set(shown);
});

const relationsToWrite = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  task: Mirrored,
  detail: IssueDetail,
  mirrored: ReadonlyArray<Mirrored>,
) {
  const current = linkable(detail);
  if (current === undefined) return undefined;
  const tasksByKey = sameTrackerTasks(task.external.ref, mirrored);
  const last = Option.getOrElse(yield* linksOf(task).get, () => NO_LINKS);
  const stored = (yield* storedLinks(tasks, task)).links;
  // A task of another project can't be named on this project's tracker.
  const links: Links = {
    parent: stored.parent !== null && tasksByKey.has(stored.parent) ? stored.parent : null,
    blockedBy: stored.blockedBy.filter((key) => tasksByKey.has(key)),
  };
  const refOf = (key: string): IssueRelationRef => {
    const found = tasksByKey.get(key)!.external.ref;
    return { scope: found.scope, key: found.key };
  };
  const write: { parent?: IssueRelationRef | null; blockedBy?: ReadonlyArray<IssueRelationRef> } =
    {};

  const shownParent = current.parent === null ? null : issueKey(current.parent);
  if (links.parent !== last.parent && links.parent !== shownParent) {
    write.parent = links.parent === null ? null : refOf(links.parent);
  }

  const shown = current.blockedBy.map(issueKey);
  const dropped = last.blockedBy.filter((key) => !links.blockedBy.includes(key));
  const wanted = [
    ...shown.filter((key) => !dropped.includes(key)),
    ...links.blockedBy.filter((key) => !last.blockedBy.includes(key) && !shown.includes(key)),
  ];
  if (wanted.length !== shown.length || wanted.some((key) => !shown.includes(key))) {
    const targets = new Map(current.blockedBy.map((target) => [issueKey(target), target] as const));
    write.blockedBy = wanted.map((key) => {
      const target = targets.get(key);
      return target === undefined ? refOf(key) : { scope: target.scope, key: target.key };
    });
  }
  return {
    links,
    write: Object.keys(write).length === 0 ? undefined : (write satisfies IssueRelationsInput),
  };
});

export const send = Effect.fn("TrackerMirror.send")(function* (
  tasks: FactoryTasks["Service"],
  issues: MirrorIssues,
  project: FactoryProject,
) {
  const pending = yield* tasks.unmirrored(project.scope);
  if (pending.length === 0) return;
  const mirrored = yield* mirroredTasks(tasks, project.scope);
  for (const task of pending) {
    const external = task.external;
    if (external === null) continue;
    yield* Effect.gen(function* () {
      const detail = yield* issues.detail(external.ref);
      const shown = detail.labels.map((label) => label.name);
      const labels = [
        ...shown.filter((name) => !name.startsWith(STATE_LABEL_PREFIX)),
        `${STATE_LABEL_PREFIX}${task.state}`,
      ];
      // An upstream issue of a fork is read-only, so its task is mirrored in only.
      const writable = detail.writable;
      const relabel =
        writable &&
        detail.capabilities.labels &&
        (labels.length !== shown.length || labels.some((name) => !shown.includes(name)));
      const linked = writable
        ? yield* relationsToWrite(tasks, { ...task, external }, detail, mirrored)
        : undefined;
      const relations = linked?.write;
      // A refused label or link must not hold back the comments; it is retried next tick.
      const updated =
        !relabel && relations === undefined
          ? true
          : yield* issues
              .update({
                ...external.ref,
                ...(relabel ? { labels } : {}),
                ...(relations === undefined ? {} : { relations }),
              })
              .pipe(
                Effect.as(true),
                logFailureAndContinue("label or link an issue", { task: task.id }),
                Effect.map((done) => done === true),
              );
      for (const entry of task.newEntries) {
        const body = writable && detail.capabilities.comment ? commentFor(task, entry) : null;
        if (body !== null)
          yield* issues.comment({ ...external.ref, body: `${FACTORY_AUTHOR_MARK}\n${body}` });
        yield* tasks.markMirrored(task.id, { entryId: entry.id });
      }
      const move = writable ? yield* issueMove(task, detail) : undefined;
      const moved =
        move === undefined
          ? true
          : yield* issues.setState({ ...external.ref, state: move.state.name }).pipe(
              Effect.andThen(move.recordOwnMove),
              Effect.as(true),
              logFailureAndContinue("open or close an issue", { task: task.id }),
              Effect.map((done) => done === true),
            );
      if (updated && linked !== undefined) yield* linksOf(task).set(linked.links);
      if (updated && moved) yield* tasks.markMirrored(task.id, { revision: task.revision });
    }).pipe(logFailureAndContinue("mirror a task to its issue", { task: task.id }));
  }
});
