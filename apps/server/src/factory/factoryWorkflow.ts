import {
  type Decision,
  type FactoryBudgets,
  FactoryProjectSettings,
  type ModelSelection,
  ProjectId,
  type ServerSettingsError,
  TASK_LABEL,
  TaskKind,
  type TaskState,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import type { ProjectOperationError } from "../project/ProjectService.ts";
import { pullRequests } from "../workflows/forgeApi.ts";
import { signal, start, store } from "../workflows/stepServices.ts";
import { every, Tick } from "../workflows/triggers.ts";
import { skip, sleep, step, stop, within, workflow } from "../workflows/workflow.ts";
import {
  agent,
  type AgentFailure,
  type AskChoice,
  type AgentOptions,
  type AgentThread,
  ask,
} from "../workflows/workflowAgent.ts";
import { choosePlacement, HERE, type Machine, Placed, type Placement } from "./FactoryPlacement.ts";
import type { FactoryProject } from "./FactorySettings.ts";
import {
  AttemptVersion,
  displayKey,
  type FactoryTasks,
  type Phase,
  type Task,
  type TaskEntry,
  TaskId,
} from "./FactoryTasks.ts";
import * as FactoryIntake from "./intake/IntakeSource.ts";
import { ReviewReport, TicketReport, TriageReport, VerifyReport, WorkerReport } from "./reports.ts";
import { type Actor, isOpen } from "./taskModel.ts";
import * as TrackerMirror from "./TrackerMirror.ts";

/** One task's lifecycle; a revived task's next generation is a new run. */
const TaskRun = Schema.Struct({ task: TaskId, generation: Schema.Int });
export const TASK_WORKFLOW = "factory-task";
export const taskRunKey = (run: typeof TaskRun.Type) => `task/${run.task}/${run.generation}`;

/** What the definition's body reaches by closure, so its runs need nothing beyond `InRun`. */
export interface FactoryDeps {
  readonly tasks: FactoryTasks["Service"];
  readonly issues: TrackerMirror.MirrorIssues;
  readonly enabledProjects: Effect.Effect<ReadonlyArray<FactoryProject>, ServerSettingsError>;
  readonly projectSettings: (
    project: ProjectId,
  ) => Effect.Effect<FactoryProjectSettings, ServerSettingsError>;
  /** This machine's report and every reachable linked machine's, read now. */
  readonly machines: Effect.Effect<ReadonlyArray<Machine>, ProjectOperationError>;
  /** True once a linked worker the engine could not stop is stopped or gone. */
  readonly stopOrphan: (thread: AgentThread) => Effect.Effect<boolean>;
  /**
   * True once the thread is settled. False while its work still runs, so the tick tries again;
   * never fails, since a thread left open is no reason to hold back a task that is done.
   */
  readonly settle: (thread: AgentThread) => Effect.Effect<boolean>;
  readonly baseTouchedSinceFork: (pullRequest: {
    readonly checkout: string;
    readonly base: string;
    readonly head: string;
  }) => Effect.Effect<boolean, Error>;
  readonly checkMerged: (pullRequest: {
    readonly checkout: string;
    readonly base: string;
    readonly head: string;
    readonly command: string;
  }) => Effect.Effect<typeof MergedCheck.Type, Error>;
  /** Creates `branch` on the project's origin from `from`, unless it is there already. */
  readonly ensureBranch: (branch: {
    readonly project: string;
    readonly branch: string;
    readonly from: string;
  }) => Effect.Effect<void, Error>;
  readonly intake: ReadonlyArray<FactoryIntake.IntakeSource>;
  readonly version: Effect.Effect<AttemptVersion>;
  /** Rebuilds and restarts this server from `main`; absent when it runs from no source checkout. */
  readonly redeploy?: Redeploy;
}

export interface Redeploy {
  /** Whether `origin/main` changes the factory's own code since the build this server runs. */
  readonly behind: Effect.Effect<boolean, Error>;
  /** Starts the rebuild, unless an agent turn or another update runs on this machine. */
  readonly start: (runId: string) => Effect.Effect<typeof RedeployStart.Type>;
  /** How `runId` ended; null while it runs. */
  readonly result: (runId: string) => Effect.Effect<typeof RedeployResult.Type | null>;
}

export const RedeployStart = Schema.Union([
  Schema.TaggedStruct("started", {}),
  Schema.TaggedStruct("busy", {}),
  Schema.TaggedStruct("failed", { detail: Schema.String }),
]);
export const RedeployResult = Schema.Struct({
  succeeded: Schema.Boolean,
  message: Schema.String,
  logTail: Schema.String,
});

export const MergedCheck = Schema.Struct({ passed: Schema.Boolean, output: Schema.String });

const Projects = Schema.Array(
  Schema.Struct({ id: ProjectId, scope: Schema.String, settings: FactoryProjectSettings }),
);
const Ready = Schema.Array(TaskRun);
const Started = Schema.Struct({ at: Schema.String, version: AttemptVersion });

const Brief = Schema.Struct({
  key: Schema.String,
  kind: TaskKind,
  scope: Schema.String,
  title: Schema.String,
  body: Schema.String,
  labels: Schema.Array(Schema.String),
  url: Schema.String,
  integration: Schema.Boolean,
  /** The branches of the open integration epics above it, outermost first. */
  epics: Schema.Array(Schema.String),
});
type Brief = typeof Brief.Type;

type Facts = Readonly<Record<string, string>>;

export const MAIN = "main";
const epicBranch = (key: string) => `epic/${key}`;
const keyUniqueAcrossStores = (task: Pick<Task, "number" | "createdAt">) =>
  `${displayKey(task)}-${Date.parse(task.createdAt).toString(36)}`;
export const taskBranch = (task: Pick<Task, "number" | "createdAt">, generation: number) =>
  `factory/${keyUniqueAcrossStores(task)}${generation === 0 ? "" : `-g${generation}`}`;
const CLOSED_CHECK = Duration.minutes(10);

/** Instructions live in the skill's markdown; a brief carries only the task's facts. */
const briefFor = (
  skill: string,
  task: Brief,
  settings: FactoryProjectSettings,
  facts: Facts,
  answers: ReadonlyArray<string>,
) =>
  [
    `Use the \`${skill}\` skill for ${task.key} (${task.url}), run by the factory.`,
    [
      ...Object.entries(facts).map(([name, value]) => `${name}: ${value}`),
      ...answers.map((said) => `Leo's answer: ${said}`),
    ].join("\n"),
    `# ${task.title}\n\n${task.body}`,
    settings.instructions,
  ]
    .filter((part) => part.trim() !== "")
    .join("\n\n");

const FREE_RETRY_CAUSES: ReadonlySet<AgentFailure> = new Set(["unstarted", "died", "stopped"]);

type Judged = {
  readonly _tag: "done" | "opened-session" | "gave-up" | "needs-you";
  readonly detail: string;
};

const judgeWork = (report: WorkerReport): Judged =>
  report.outcome === "pull-request"
    ? { _tag: "done", detail: report.url }
    : report.outcome === "needs-you"
      ? { _tag: "needs-you", detail: report.question }
      : { _tag: "gave-up", detail: `${report.why} Try next: ${report.tryNext}` };

const judgeReview = (report: ReviewReport): Judged =>
  report.outcome === "approve"
    ? { _tag: "done", detail: "approved" }
    : report.outcome === "changes"
      ? { _tag: "done", detail: report.requests }
      : report.outcome === "needs-you"
        ? { _tag: "needs-you", detail: report.question }
        : { _tag: "gave-up", detail: report.why };

const judgeTriage = (report: TriageReport): Judged =>
  report.outcome === "file" || report.outcome === "drop"
    ? { _tag: "done", detail: report.outcome === "file" ? report.title : report.why }
    : report.outcome === "needs-you"
      ? { _tag: "needs-you", detail: report.question }
      : { _tag: "gave-up", detail: `${report.why} Try next: ${report.tryNext}` };

const judgeTicket = (report: TicketReport): Judged =>
  report.outcome === "resolved"
    ? { _tag: "done", detail: report.resolution }
    : report.outcome === "session"
      ? { _tag: "opened-session", detail: report.opening }
      : { _tag: "gave-up", detail: `${report.why} Try next: ${report.tryNext}` };

const judgeVerify = (report: VerifyReport): Judged =>
  report.outcome === "passed"
    ? { _tag: "done", detail: report.seen }
    : report.outcome === "failed"
      ? { _tag: "done", detail: `${report.check} failed: ${report.seen}` }
      : report.outcome === "needs-you"
        ? { _tag: "needs-you", detail: report.question }
        : { _tag: "gave-up", detail: `${report.why} Try next: ${report.tryNext}` };

const fixBriefFor = (
  task: Brief,
  base: string,
  failed: Extract<VerifyReport, { outcome: "failed" }>,
) =>
  [
    "## Why",
    `After [${task.key}](${task.url}) merged into \`${base}\`, the agent that drove it in a real client found this check failing:\n\n> ${failed.check}\n\nWhat it saw: ${failed.seen}`,
    "## What the user sees when it's done",
    `What ${task.key} promised: the check above holds on \`${base}\`.`,
    "## Done means",
    `- ${failed.check}`,
    "## Known so far (writer's guesses)",
    `Read ${task.key} for the rest of what it was meant to do; this task fixes only the failing check.`,
  ].join("\n\n");

const needsYouWait = (nth: number) => `needs-you/${nth}`;

const DROP: AskChoice = { value: "drop", description: "Drop the task." };
const RETRY: ReadonlyArray<AskChoice> = [
  { value: "retry", description: "Go on; your reason goes to the next agent." },
  DROP,
];
const APPROVE: ReadonlyArray<AskChoice> = [
  { value: "build", description: "File it Ready to build." },
  DROP,
];
const SESSION: ReadonlyArray<AskChoice> = [
  {
    value: "resolved",
    requireReason: true,
    description: "Close the ticket; your reason is its resolution.",
  },
  DROP,
];

const LOAD_SHOWS_A_START_MS = 30_000;
const redeployLease = store.entry("factory/redeploy/renewed-at", Schema.Number);
const REDEPLOY_LEASE_LAPSES_AFTER = Duration.minutes(5);
const lastStart = store.entry("factory/placement/last-start", Schema.Number);
const OrphanThread = Schema.Struct({ threadId: Schema.String, environment: Schema.String });
const ORPHANS = "factory/orphan/";
const orphan = (thread: typeof OrphanThread.Type) =>
  store.entry(`${ORPHANS}${thread.environment}/${thread.threadId}`, OrphanThread);
// A worker that leaves a background command running when it reports cannot be settled until it ends.
const UnsettledThread = Schema.Struct({
  threadId: Schema.String,
  environment: Schema.optional(Schema.String),
  since: Schema.Number,
});
const UNSETTLED = "factory/unsettled/";
const SETTLE_GIVES_UP_AFTER = Duration.days(1);
const unsettled = (thread: AgentThread) =>
  store.entry(`${UNSETTLED}${thread.environment ?? HERE}/${thread.threadId}`, UnsettledThread);

const taskWorkflow = (deps: FactoryDeps) =>
  workflow(
    TASK_WORKFLOW,
    {
      version: 1,
      payload: TaskRun,
      asks: { "needs-you": "Needs you", digest: "Epic digest", approve: "Approve to build" },
      onEnd: (payload, end) =>
        end.outcome !== "cancelled"
          ? Effect.void
          : Effect.flatMap(deps.tasks.get(payload.task), (found) =>
              found.generation === payload.generation && isOpen(found.state)
                ? deps.tasks.transition(
                    payload.task,
                    "dropped",
                    { kind: "factory", runId: end.id },
                    end.reason ?? "Its run was cancelled.",
                  )
                : Effect.void,
            ),
    },
    Effect.fn("factory.task")(function* (payload, run) {
      const by = { kind: "factory", runId: run.id } as const;
      const id = payload.task;
      const task = yield* step(
        "task",
        { returns: Brief },
        Effect.gen(function* () {
          const found = yield* deps.tasks.get(id);
          const epics: Array<string> = [];
          for (let above = found.parent; above !== null;) {
            const parent = yield* deps.tasks.get(above);
            if (!isOpen(parent.state) || !parent.labels.includes(TASK_LABEL.integration)) break;
            epics.unshift(epicBranch(displayKey(parent)));
            above = parent.parent;
          }
          return {
            key: displayKey(found),
            kind: found.kind,
            scope: found.scope,
            title: found.title,
            body: found.body,
            labels: found.labels,
            url: found.url,
            integration: found.labels.includes(TASK_LABEL.integration),
            epics,
          };
        }),
      );
      let settings = yield* step(
        "settings",
        { returns: FactoryProjectSettings },
        deps.projectSettings(ProjectId.make(task.scope)),
      );
      const budgets = settings.budgets;

      // A task dropped or revived since this run started is no longer this run's to move or merge.
      const ours = (found: Task) =>
        found.generation === payload.generation && found.state !== "dropped";
      const threads: Array<AgentThread> = [];
      let settledUpTo = 0;
      let settles = 0;
      const settleThreads = Effect.suspend(() => {
        const batch = threads.slice(settledUpTo);
        settledUpTo = threads.length;
        if (batch.length === 0) return Effect.void;
        return step(
          `settle/${++settles}`,
          { returns: Schema.Void },
          Effect.forEach(
            batch,
            (thread) =>
              Effect.flatMap(deps.settle(thread), (done) =>
                done
                  ? Effect.void
                  : Effect.flatMap(Clock.currentTimeMillis, (since) =>
                      unsettled(thread).set({ ...thread, since }),
                    ),
              ),
            { discard: true },
          ),
        );
      });
      const superseded = () =>
        Effect.andThen(
          settleThreads,
          skip(`${task.key} was dropped or revived since this run started.`),
        );
      let moves = 0;
      let state: TaskState = "ready";
      const move = (to: TaskState, reason?: string) =>
        Effect.flatMap(
          step(
            `move/${++moves}/${to}`,
            { returns: Schema.Boolean },
            Effect.flatMap(deps.tasks.get(id), (found) =>
              ours(found)
                ? deps.tasks.transition(id, to, by, reason, payload.generation).pipe(
                    Effect.as(true),
                    // Dropped or revived between the read and the move.
                    Effect.catchTags({
                      TaskTransitionError: (refused) =>
                        Effect.flatMap(deps.tasks.get(id), (now) =>
                          ours(now) ? Effect.fail(refused) : Effect.succeed(false),
                        ),
                    }),
                  )
                : Effect.succeed(false),
            ),
          ),
          (moved) => (moved ? Effect.sync(() => void (state = to)) : superseded()),
        );
      const enter = (to: TaskState) => (state === to ? Effect.void : move(to));
      // One step per entry, so a retried write does not repeat the ones before it.
      const write = (name: string, entry: Parameters<FactoryTasks["Service"]["record"]>[1]) =>
        step(
          name,
          { returns: Schema.Void },
          Effect.gen(function* () {
            if (ours(yield* deps.tasks.get(id))) yield* deps.tasks.record(id, entry);
          }),
        );
      const record = Effect.fnUntraced(function* (
        name: string,
        phase: Phase,
        started: typeof Started.Type,
        thread: AgentThread | undefined,
        outcome: "succeeded" | "failed" | "needs-you",
        failure: "infra" | "agent" | null,
        detail: string,
        decisions: ReadonlyArray<Decision>,
      ) {
        yield* write(`${name}/record`, {
          type: "attempt",
          by,
          phase,
          thread:
            thread === undefined
              ? null
              : { threadId: thread.threadId, environmentId: thread.environment ?? null },
          outcome,
          failure,
          detail,
          startedAt: started.at,
          version: started.version,
        });
        const decider =
          thread === undefined ? by : { kind: "agent" as const, threadId: thread.threadId };
        for (const [index, decision] of decisions.entries()) {
          yield* write(`${name}/decision/${index}`, { type: "decision", by: decider, decision });
        }
      });

      const drop = Effect.fnUntraced(function* (reason: string, outcome: string) {
        yield* move("dropped", reason);
        yield* settleThreads;
        return yield* stop(`${task.key} ${outcome}.`);
      });

      let asked = 0;
      const raise = Effect.fnUntraced(function* (
        reason: string,
        choices: ReadonlyArray<AskChoice>,
        pullRequest?: string,
      ) {
        // The store records no move to where a task already is, so asking again from Needs you
        // would leave no reason and no question a comment could answer.
        if (state === "needs-you") yield* move("building");
        yield* move("needs-you", reason);
        const answer = yield* ask(needsYouWait(++asked), {
          title: `${task.key} needs you: ${reason}`,
          kind: "needs-you",
          choices,
          links: [
            { label: task.key, url: task.url },
            ...(pullRequest === undefined || pullRequest === ""
              ? []
              : [{ label: "Pull request", url: pullRequest }]),
          ],
        });
        const given = Option.getOrUndefined(answer);
        if (given?.choice === "drop") {
          return yield* drop(given.reason ?? "Dropped from its Needs-you question.", "was dropped");
        }
        return given;
      });
      const leosAnswers: Array<string> = [];
      const brief = (skill: string, facts: Facts) =>
        briefFor(skill, task, settings, facts, leosAnswers);
      const needsYou = Effect.fnUntraced(function* (reason: string, pullRequest?: string) {
        yield* settleThreads;
        const said = (yield* raise(reason, RETRY, pullRequest))?.reason?.trim() ?? "";
        if (said !== "") leosAnswers.push(said);
        settings = yield* step(
          `settings/${asked}`,
          { returns: FactoryProjectSettings },
          deps.projectSettings(ProjectId.make(task.scope)),
        );
      });

      let placements = 0;
      const place = Effect.fnUntraced(function* (
        provider: string | null,
        exclude: ReadonlyArray<string>,
        hereOnly: boolean,
      ) {
        // A provider reads as not ready until its first check after a restart, here or on a
        // peer, so `none` gets a second look a minute later before it asks.
        let unplaced = false;
        while (true) {
          const nth = ++placements;
          const placed = yield* within(
            "factory-placement",
            { limit: 1 },
            Effect.gen(function* () {
              const gap = yield* step(
                `place/${nth}/gap`,
                { returns: Schema.Number },
                Effect.gen(function* () {
                  const last = yield* lastStart.get;
                  const now = yield* Clock.currentTimeMillis;
                  return Option.match(last, {
                    onNone: () => 0,
                    onSome: (at) => Math.max(0, at + LOAD_SHOWS_A_START_MS - now),
                  });
                }),
              );
              if (gap > 0) yield* sleep(`place/${nth}/after-last-start`, Duration.millis(gap));
              return yield* step(
                `place/${nth}`,
                { returns: Placed },
                Effect.gen(function* () {
                  const machines = yield* Effect.option(deps.machines);
                  const now = yield* Clock.currentTimeMillis;
                  if (Option.isNone(machines)) return { _tag: "full" } as const;
                  const redeploying = Option.exists(
                    yield* redeployLease.get,
                    (renewedAt) => now - renewedAt < Duration.toMillis(REDEPLOY_LEASE_LAPSES_AFTER),
                  );
                  const chosen = choosePlacement(
                    hereOnly
                      ? machines.value.filter((machine) => machine.environment === undefined)
                      : machines.value,
                    { project: task.scope, provider, exclude, busy: redeploying ? [HERE] : [] },
                    now,
                  );
                  if (chosen._tag === "placed") yield* lastStart.set(now);
                  return chosen;
                }),
              );
            }),
          );
          if (placed._tag === "placed" || (placed._tag === "none" && unplaced)) return placed;
          unplaced = placed._tag === "none";
          yield* sleep(`place/${nth}/${placed._tag}`, "1 minute");
        }
      });

      const attempts: Partial<Record<Phase, number>> = {};
      const phase = Effect.fn("factory.phase")(function* <A>(
        kind: Phase,
        budget: number,
        judge: (report: A) => Judged,
        decisionsOf: (report: A) => ReadonlyArray<Decision>,
        provider: () => string | null,
        launch: (facts: Facts, at: Placement) => AgentOptions<A, unknown>,
        given: Facts,
        pullRequest?: string,
      ) {
        let agentFailures = 0;
        let infraStreak = 0;
        let facts = given;
        let exclude: ReadonlyArray<string> = [];
        while (true) {
          yield* enter(
            kind === "review" || kind === "final-review" || kind === "verify"
              ? "reviewing"
              : "building",
          );
          // These skills write to the task store, which issue tools reach only on its own server.
          const placed = yield* place(
            provider(),
            exclude,
            kind === "research" || kind === "session" || kind === "triage",
          );
          if (placed._tag === "none") {
            yield* needsYou(placed.why, pullRequest);
            facts = given;
            continue;
          }
          const at = placed.placement;
          const nth = (attempts[kind] ?? 0) + 1;
          attempts[kind] = nth;
          const name = `${kind}/${nth}`;
          const started = yield* step(
            `${name}/started`,
            { returns: Started },
            Effect.all({
              at: Effect.map(DateTime.now, DateTime.formatIso),
              version: deps.version,
            }),
          );
          const tried = yield* agent.try(name, launch(facts, at));
          if (tried.thread !== undefined) threads.push(tried.thread);
          let detail: string;
          let infra = false;
          exclude = [];
          if (tried.outcome === "failed") {
            infra = FREE_RETRY_CAUSES.has(tried.cause);
            detail = tried.reason;
            if (infra) exclude = [at.environment ?? HERE];
            const lost = tried.thread;
            if (tried.cause === "died" && lost?.environment !== undefined) {
              const stray = { threadId: lost.threadId, environment: lost.environment };
              yield* step(`${name}/orphan`, { returns: Schema.Void }, orphan(stray).set(stray));
            }
            yield* record(
              name,
              kind,
              started,
              tried.thread,
              "failed",
              infra ? "infra" : "agent",
              detail,
              [],
            );
          } else {
            const judged = judge(tried.value);
            detail = judged.detail;
            yield* record(
              name,
              kind,
              started,
              tried.thread,
              judged._tag === "done"
                ? "succeeded"
                : judged._tag === "gave-up"
                  ? "failed"
                  : "needs-you",
              judged._tag === "gave-up" ? "agent" : null,
              detail,
              decisionsOf(tried.value),
            );
            if (judged._tag === "done" || judged._tag === "opened-session") {
              return { report: tried.value, thread: tried.thread };
            }
            if (judged._tag === "needs-you") {
              yield* needsYou(detail, pullRequest);
              facts = given;
              agentFailures = 0;
              infraStreak = 0;
              continue;
            }
          }
          if (infra) infraStreak++;
          else {
            infraStreak = 0;
            agentFailures++;
          }
          if (infra ? infraStreak <= budgets.infraRetries : agentFailures < budget) {
            facts = { ...given, "Last attempt": detail };
            continue;
          }
          yield* needsYou(
            infra
              ? `The ${kind} could not run ${infraStreak} times in a row: ${detail}`
              : `The ${kind} failed ${agentFailures} times: ${detail}`,
            pullRequest,
          );
          facts = given;
          agentFailures = 0;
          infraStreak = 0;
        }
      });

      const modelOf = (chosen: ModelSelection | null) => (chosen === null ? {} : { model: chosen });
      const model = () => modelOf(settings.builder);
      const builder = () => settings.builder?.instanceId ?? null;
      const base = task.epics.at(-1) ?? MAIN;
      // The worker pushes here from a worktree of its own: a launch refuses a branch that exists,
      // which a retried round's would. An earlier generation's branch outlives it.
      const branch = task.integration
        ? epicBranch(task.key)
        : yield* step(
            "branch",
            { returns: Schema.String },
            Effect.map(deps.tasks.get(id), (found) => taskBranch(found, payload.generation)),
          );
      const branchFacts = {
        "Base branch": base,
        Branch: branch,
        ...(task.integration ? { "Integration epic": branch } : {}),
      };
      let branchTries = 0;
      const ensureBranches = Effect.fnUntraced(function* () {
        const chain = [MAIN, ...task.epics, ...(task.integration ? [branch] : [])];
        for (const [index, from] of chain.slice(0, -1).entries()) {
          const made = chain[index + 1]!;
          while (true) {
            const tried = yield* step.try(
              `branch/${++branchTries}`,
              { returns: Schema.Void },
              deps.ensureBranch({ project: task.scope, branch: made, from }),
            );
            if (tried.outcome === "done") break;
            yield* needsYou(`${made} could not be created from ${from}: ${tried.reason}`);
          }
        }
      });
      const where = (at: Placement) =>
        at.environment === undefined
          ? { project: at.project, issue: { project: task.scope, url: task.url } }
          : { project: at.project, environment: at.environment };
      const work = (kind: "build" | "fix", given: Facts, pullRequest?: string) =>
        Effect.map(
          phase(
            kind,
            budgets.build,
            judgeWork,
            (report: WorkerReport) => report.decisions,
            builder,
            (facts, at) => ({
              brief: brief("maestro-worker", {
                ...branchFacts,
                ...(pullRequest === undefined ? {} : { "Pull request": pullRequest }),
                ...facts,
              }),
              title: `${kind === "build" ? "Build" : "Fix"} ${task.key}: ${task.title}`,
              returns: WorkerReport,
              ...model(),
              ...where(at),
              workspace: {
                type: "worktree",
                baseRef: task.integration ? branch : base,
                startFromOrigin: true,
              },
            }),
            given,
            pullRequest,
          ),
          (done) => done.report,
        );

      const build = Effect.fnUntraced(function* () {
        yield* ensureBranches();
        let reviews = 0;
        const review = Effect.fnUntraced(function* (pullRequest: string, given: Facts) {
          const reviewer = yield* step(
            `reviewer/${++reviews}`,
            { returns: Schema.NullOr(Schema.Int) },
            settings.reviewers.length === 0
              ? Effect.succeed(null)
              : Random.nextIntBetween(0, settings.reviewers.length, { halfOpen: true }),
          );
          const reviewModel = () =>
            (reviewer === null ? undefined : settings.reviewers[reviewer]) ?? settings.builder;
          return yield* Effect.map(
            phase(
              task.integration ? "final-review" : "review",
              budgets.review,
              judgeReview,
              (report: ReviewReport) => report.decisions,
              () => reviewModel()?.instanceId ?? null,
              (facts, at) => ({
                brief: brief("maestro-reviewer", {
                  ...branchFacts,
                  "Pull request": pullRequest,
                  ...facts,
                }),
                title: `Review ${task.key}: ${task.title}`,
                returns: ReviewReport,
                ...modelOf(reviewModel()),
                ...where(at),
                workspace: { type: "worktree", baseRef: branch, startFromOrigin: true },
              }),
              given,
              pullRequest,
            ),
            (done) => done.report,
          );
        });

        let waits = 0;
        const checks = (pullRequest: { readonly project: string; readonly url: string }) =>
          Effect.map(
            pullRequests.wait(`checks/${++waits}`, pullRequest, {
              until: "checks",
              timeout: Duration.minutes(budgets.reviewTimeoutMinutes),
            }),
            (standing) =>
              Option.isNone(standing)
                ? "stuck"
                : standing.value.state !== "open"
                  ? standing.value.state
                  : standing.value.checks === "failing"
                    ? "failing"
                    : "passing",
          );

        let facts: Facts = {};
        let pullRequest: { readonly project: string; readonly url: string } | undefined;
        let rounds = 0;
        let heads = 0;
        let mains = 0;
        let mergedChecks = 0;
        let merges = 0;
        const spendRound = Effect.fnUntraced(function* (why: string) {
          if (++rounds <= budgets.fixRounds) return;
          yield* needsYou(`${why} That is past ${budgets.fixRounds} fix rounds.`, pullRequest?.url);
          // The round that asked runs on Leo's answer, so it is the first of the fresh count.
          rounds = 1;
        });
        const fix = Effect.fnUntraced(function* (url: string, requests: string) {
          yield* spendRound(requests);
          yield* work("fix", { ...facts, Fix: requests }, url);
          facts = {};
        });
        const lost = Effect.fnUntraced(function* (url: string, standing: "closed" | "stuck") {
          yield* needsYou(
            standing === "closed" ? `${url} was closed.` : `The checks on ${url} did not settle.`,
            url,
          );
          if (standing === "closed") pullRequest = undefined;
        });

        let childChecks = 0;
        while (
          task.integration &&
          !(yield* step(
            `children/${++childChecks}`,
            { returns: Schema.Boolean },
            Effect.map(deps.tasks.relations(id), ({ children }) =>
              children.some((child) => child.state === "done"),
            ),
          ))
        ) {
          yield* needsYou(`None of ${task.key}'s children is done, so it has nothing to merge.`);
        }

        while (true) {
          if (pullRequest === undefined) {
            const built = yield* work("build", facts);
            facts = {};
            const url = built.outcome === "pull-request" ? built.url : "";
            const head = yield* step.try(
              `head/${++heads}`,
              { returns: Schema.String },
              Effect.map(
                pullRequests.read({ project: task.scope, url }),
                (found) => found.headBranch,
              ),
            );
            if (head.outcome === "failed" || head.value !== branch) {
              yield* needsYou(`${url} is not a pull request from ${branch}.`, url);
              continue;
            }
            pullRequest = { project: task.scope, url };
          }
          const url = pullRequest.url;
          yield* enter("reviewing");

          const before = yield* checks(pullRequest);
          if (before === "merged") break;
          if (before === "closed" || before === "stuck") {
            yield* lost(url, before);
            continue;
          }
          if (before === "failing") {
            yield* fix(url, `The checks on ${url} fail.`);
            continue;
          }

          const verdict = yield* review(url, facts);
          facts = {};
          if (verdict.outcome === "changes") {
            yield* fix(url, verdict.requests);
            continue;
          }

          const reviewedChecks = yield* checks(pullRequest);
          if (reviewedChecks === "merged") break;
          if (reviewedChecks === "closed" || reviewedChecks === "stuck") {
            yield* lost(url, reviewedChecks);
            continue;
          }
          if (reviewedChecks === "failing") {
            yield* fix(url, `After review, the checks on ${url} fail.`);
            continue;
          }

          const touched = yield* step.try(
            `main/${++mains}`,
            {
              returns: Schema.Boolean,
              retry: { times: budgets.infraRetries, schedule: Schedule.exponential("2 seconds") },
            },
            Effect.flatMap(pullRequests.read(pullRequest), (found) =>
              deps.baseTouchedSinceFork({
                checkout: found.workspaceRoot,
                base: found.baseBranch,
                head: found.headBranch,
              }),
            ),
          );
          if (touched.outcome === "failed") {
            yield* needsYou(
              `${base} could not be checked before merging: it failed ${budgets.infraRetries + 1} times in a row. Last error: ${touched.reason}. Make sure that checkout can fetch origin (no git command left running, no stale .git lock file), then retry.`,
              url,
            );
            continue;
          }
          if (touched.value) {
            yield* spendRound(`${base} changed files that ${url} changes since its review.`);
            facts = {
              ...facts,
              "Main changed": `${base} moved past this pull request's base and changed files it changes. ${task.integration ? "Merge it in" : "Rebase onto it"} and review again.`,
            };
            continue;
          }

          if (settings.checkCommand.trim() !== "") {
            const checked = yield* step.try(
              `merged-check/${++mergedChecks}`,
              {
                returns: MergedCheck,
                retry: { times: budgets.infraRetries, schedule: Schedule.exponential("2 seconds") },
              },
              Effect.flatMap(pullRequests.read(pullRequest), (found) =>
                deps.checkMerged({
                  checkout: found.workspaceRoot,
                  base: found.baseBranch,
                  head: found.headBranch,
                  command: settings.checkCommand,
                }),
              ),
            );
            if (checked.outcome === "failed") {
              yield* needsYou(
                `The checks on ${url} merged into ${base} could not run: they failed ${budgets.infraRetries + 1} times in a row. Last error: ${checked.reason}. Make sure that checkout can fetch origin and run \`${settings.checkCommand}\`, then retry.`,
                url,
              );
              continue;
            }
            if (!checked.value.passed) {
              yield* fix(
                url,
                `Merged into the current ${base}, ${url} fails \`${settings.checkCommand}\`:\n\n\`\`\`\n${checked.value.output}\n\`\`\``,
              );
              continue;
            }
          }

          const merge = ++merges;
          const merged = yield* step.try(
            `merge/${merge}`,
            { returns: Schema.Boolean },
            Effect.flatMap(deps.tasks.get(id), (found) =>
              ours(found)
                ? Effect.as(
                    pullRequests.act(pullRequest!, "merge", { mergeMethod: settings.mergeMethod }),
                    true,
                  )
                : Effect.succeed(false),
            ),
          );
          if (merged.outcome === "done") {
            if (!merged.value) return yield* superseded();
            break;
          }
          // The host may have taken a merge whose reply was lost.
          const landed = yield* step.try(
            `merged/${merge}`,
            { returns: Schema.Boolean },
            Effect.map(pullRequests.read(pullRequest), (found) => found.state === "merged"),
          );
          if (landed.outcome === "done" && landed.value) break;
          yield* needsYou(`${url} could not be merged: ${merged.reason}`, url);
        }
      });

      let redeploys = 0;
      const redeploy = Effect.fnUntraced(function* (live: Redeploy) {
        const renewLease = Effect.flatMap(Clock.currentTimeMillis, redeployLease.set);
        const release = (nth: number, what: string) =>
          step(`redeploy/${nth}/${what}/release`, { returns: Schema.Void }, redeployLease.delete);
        while (true) {
          const nth = ++redeploys;
          const behind = yield* step.try(
            `redeploy/${nth}/behind`,
            {
              returns: Schema.Boolean,
              retry: { times: budgets.infraRetries, schedule: Schedule.exponential("2 seconds") },
            },
            live.behind,
          );
          if (behind.outcome === "failed") {
            yield* needsYou(
              `the factory could not tell whether ${base} changed its own code, so it may still run the old build: ${behind.reason}`,
            );
            continue;
          }
          if (!behind.value) return yield* release(nth, "current");
          const runId = `factory-${run.id}-${nth}`;
          const started = yield* step(
            `redeploy/${nth}/start`,
            { returns: RedeployStart },
            Effect.andThen(renewLease, live.start(runId)),
          );
          if (started._tag === "busy") {
            yield* sleep(`redeploy/${nth}/busy`, "1 minute");
            continue;
          }
          if (started._tag === "failed") {
            yield* release(nth, "unstarted");
            yield* needsYou(
              `the factory could not rebuild itself after merging its own code: ${started.detail}`,
            );
            continue;
          }
          let result: typeof RedeployResult.Type | null = null;
          for (let checks = 1; result === null; checks++) {
            result = yield* step(
              `redeploy/${nth}/result/${checks}`,
              { returns: Schema.NullOr(RedeployResult) },
              Effect.andThen(renewLease, live.result(runId)),
            );
            if (result === null) yield* sleep(`redeploy/${nth}/wait/${checks}`, "30 seconds");
          }
          yield* release(nth, "ended");
          if (result.succeeded) {
            return yield* step(
              `redeploy/${nth}/live`,
              { returns: Schema.Void },
              Effect.gen(function* () {
                if (!ours(yield* deps.tasks.get(id))) return;
                yield* deps.tasks.comment(id, `**Redeployed the factory:** ${result.message}`, by);
              }),
            );
          }
          yield* needsYou(
            `the factory's rebuild after this merge failed, so it keeps running the previous build. ${result.message}\n\nEnd of the log:\n\n\`\`\`\n${result.logTail}\n\`\`\``,
          );
        }
      });

      const verify = Effect.fnUntraced(function* () {
        for (let round = 1; ; round++) {
          const { report } = yield* phase(
            "verify",
            budgets.review,
            judgeVerify,
            (found: VerifyReport) => found.decisions,
            builder,
            (given, at) => ({
              brief: brief("verify", { "Merged into": base, ...given }),
              title: `Verify ${task.key}: ${task.title}`,
              returns: VerifyReport,
              ...model(),
              ...where(at),
              workspace: { type: "worktree", baseRef: base, startFromOrigin: true },
            }),
            {},
          );
          if (report.outcome === "passed") {
            return yield* step(
              `verify/${round}/passed`,
              { returns: Schema.Void },
              Effect.gen(function* () {
                if (!ours(yield* deps.tasks.get(id))) return;
                yield* deps.tasks.comment(
                  id,
                  `**Verified on \`${base}\`:** every check in Done means passed.\n\n${report.seen}`,
                  by,
                );
              }),
            );
          }
          if (report.outcome !== "failed") continue;
          const fix = yield* step(
            `verify/${round}/fix`,
            { returns: Schema.Struct({ id: TaskId, key: Schema.String, url: Schema.String }) },
            Effect.gen(function* () {
              const { parent } = yield* deps.tasks.get(id);
              const landsOnEpic = task.epics.length > 0;
              const filed = yield* deps.tasks.create(
                {
                  scope: task.scope,
                  kind: "build",
                  title: `Fix ${task.key} on ${base}: ${task.title}`,
                  body: fixBriefFor(task, base, report),
                  labels: [TASK_LABEL.ui],
                  parent: landsOnEpic ? (parent ?? undefined) : undefined,
                },
                by,
              );
              return { id: filed.id, key: displayKey(filed), url: filed.url };
            }),
          );
          yield* step(
            `verify/${round}/blocked`,
            { returns: Schema.Void },
            Effect.gen(function* () {
              const { blockedBy } = yield* deps.tasks.relations(id);
              if (blockedBy.some((blocker) => blocker.id === fix.id)) return;
              yield* deps.tasks.update(
                id,
                { blockedBy: [...blockedBy.map((blocker) => blocker.id), fix.id] },
                by,
              );
            }),
          );
          yield* step(
            `verify/${round}/failed`,
            { returns: Schema.Void },
            deps.tasks
              .comment(
                id,
                `**Verify on \`${base}\` failed:** ${report.check}\n\nWhat the agent saw: ${report.seen}\n\nFiled [${fix.key}](${fix.url}) to fix it.`,
                by,
              )
              .pipe(Effect.asVoid),
          );
          for (let checks = 1; ; checks++) {
            const fixed = yield* step(
              `verify/${round}/fixed/${checks}`,
              { returns: Schema.NullOr(Schema.Boolean) },
              Effect.map(deps.tasks.get(fix.id), (found) =>
                isOpen(found.state) ? null : found.state === "done",
              ),
            );
            if (fixed === true) return;
            if (fixed === false) {
              yield* needsYou(
                `its fix ${fix.key} was dropped, so "${report.check}" may still fail on ${base}. Retry verifies it again.`,
              );
              break;
            }
            yield* sleep(`verify/${round}/fix-wait/${checks}`, CLOSED_CHECK);
          }
        }
      });

      const postResolutionOnce = (resolution: string, by: Actor) =>
        step(
          "resolution",
          { returns: Schema.Void },
          Effect.gen(function* () {
            if (!ours(yield* deps.tasks.get(id))) return;
            const { entries } = yield* deps.tasks.timeline(id);
            if (entries.some((entry) => entry.type === "comment" && entry.body === resolution)) {
              return;
            }
            yield* deps.tasks.comment(id, resolution, by);
          }),
        );

      const ticket = Effect.fnUntraced(function* () {
        yield* ensureBranches();
        const done = yield* phase(
          task.kind === "research" ? "research" : "session",
          budgets.build,
          judgeTicket,
          (report: TicketReport) => report.decisions,
          builder,
          (facts, at) => ({
            brief: brief("wayfinder", {
              Kind: task.kind,
              "Base branch": base,
              ...facts,
            }),
            title: `${task.kind === "research" ? "Research" : "Open"} ${task.key}: ${task.title}`,
            returns: TicketReport,
            ...model(),
            ...where(at),
            workspace: { type: "worktree", baseRef: base, startFromOrigin: true },
          }),
          {},
        );
        if (done.report.outcome === "resolved") {
          return yield* postResolutionOnce(done.report.resolution, {
            kind: "agent",
            threadId: done.thread.threadId,
          });
        }
        const answer = yield* raise(`its ${task.kind} session is open in its thread.`, SESSION);
        yield* postResolutionOnce(answer?.reason ?? "", { kind: "person", name: "you" });
      });

      const triage = Effect.fnUntraced(function* () {
        const untrusted = task.labels.includes(TASK_LABEL.untrusted);
        const { report } = yield* phase(
          "triage",
          budgets.build,
          judgeTriage,
          (found: TriageReport) => found.decisions,
          builder,
          (facts, at) => ({
            brief: brief("triage-issues", {
              "Base branch": base,
              Source: untrusted ? "untrusted, so triage it read-only" : "trusted",
              ...facts,
            }),
            title: `Triage ${task.key}: ${task.title}`,
            returns: TriageReport,
            ...model(),
            ...where(at),
            workspace: { type: "worktree", baseRef: base, startFromOrigin: true },
            ...(untrusted ? { interactionMode: "plan" as const, readOnly: true as const } : {}),
          }),
          {},
        );
        if (report.outcome === "drop") {
          return yield* drop(report.why, "was dropped by its triage");
        }
        if (report.outcome !== "file") return;
        if (untrusted) {
          yield* move("needs-you", `its triage would file "${report.title}" to build.`);
          const answer = yield* ask("approve", {
            title: `${task.key}: build "${report.title}"?`,
            kind: "approve",
            choices: APPROVE,
            links: [{ label: task.key, url: task.url }],
          });
          const given = Option.getOrUndefined(answer);
          if (given?.choice !== "build") {
            return yield* drop(given?.reason ?? "Not approved to build.", "was not approved");
          }
        }
        const filed = yield* step(
          "file",
          { returns: Schema.String },
          Effect.map(
            deps.tasks.create(
              {
                scope: task.scope,
                kind: "build",
                title: report.title,
                body: `${report.body}

Filed by the triage of [${task.key}](${task.url}).`,
                labels: report.ui ? [TASK_LABEL.ui] : [],
              },
              by,
            ),
            displayKey,
          ),
        );
        yield* postResolutionOnce(`Filed ${filed} to build.`, by);
      });

      if (task.kind === "build") {
        yield* build();
        if (base === MAIN && deps.redeploy !== undefined) yield* redeploy(deps.redeploy);
        if (task.integration || task.labels.includes(TASK_LABEL.ui)) yield* verify();
      } else yield* task.labels.includes(TASK_LABEL.triage) ? triage() : ticket();
      yield* move("done");
      yield* settleThreads;
      if (!task.integration) return;

      const retro = yield* step(
        "retro",
        { returns: Schema.Struct({ id: TaskId, key: Schema.String, url: Schema.String }) },
        Effect.flatMap(attemptsOf(deps.tasks, id, budgets), (attempts) =>
          Effect.map(
            deps.tasks.create(
              {
                scope: task.scope,
                kind: "research",
                title: `Retro: ${task.title}`,
                body: `Use the \`retro\` skill on the integration epic ${task.key} (${task.url}), which just merged.\n\n${attempts}`,
              },
              by,
            ),
            (filed) => ({ id: filed.id, key: displayKey(filed), url: filed.url }),
          ),
        ),
      );
      for (let checks = 1; ; checks++) {
        const closed = yield* step(
          `retro/${checks}`,
          { returns: Schema.Boolean },
          Effect.map(deps.tasks.get(retro.id), (found) => !isOpen(found.state)),
        );
        if (closed) break;
        yield* sleep(`retro-wait/${checks}`, CLOSED_CHECK);
      }
      yield* step(
        "digest/comment",
        { returns: Schema.Void },
        Effect.flatMap(digestOf(deps.tasks, id, retro.id), (body) =>
          deps.tasks.comment(id, body, by),
        ),
      );
      yield* ask("seen", {
        title: `${task.key} merged: its digest of decisions is on the task`,
        kind: "digest",
        choices: ["seen"],
        links: [
          { label: task.key, url: task.url },
          { label: retro.key, url: retro.url },
        ],
      });
    }),
  );

const digestOf = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  epic: TaskId,
  retro: TaskId,
) {
  const { children } = yield* tasks.relations(epic);
  const retroTask = yield* tasks.get(retro);
  const sections: Array<string> = [];
  for (const found of [yield* tasks.get(epic), ...children, retroTask]) {
    const decisions = (yield* wholeTimeline(tasks, found.id)).flatMap((entry) =>
      entry.type === "decision" ? [entry.decision] : [],
    );
    if (decisions.length === 0) continue;
    sections.push(
      [
        `### ${displayKey(found)}: ${found.title}`,
        ...decisions.map(
          (decision) =>
            `- **${decision.what}**: ${decision.why} (instead of: ${decision.alternative})`,
        ),
      ].join("\n"),
    );
  }
  const filed = (yield* everyTask(tasks, retroTask.scope, TASK_LABEL.selfImprovement)).filter(
    (found) =>
      found.createdAt >= retroTask.createdAt &&
      (retroTask.closedAt === null || found.createdAt <= retroTask.closedAt),
  );
  return [
    "## Digest",
    sections.length === 0 ? "No agent made a call of its own." : sections.join("\n\n"),
    "### Filed by the retro",
    filed.length === 0
      ? "Nothing."
      : filed.map((found) => `- [${displayKey(found)}](${found.url}): ${found.title}`).join("\n"),
  ].join("\n\n");
});

const attemptsOf = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  epic: TaskId,
  budgets: FactoryBudgets,
) {
  const { children } = yield* tasks.relations(epic);
  const lines: Array<string> = [];
  const slow: Array<string> = [];
  for (const found of [...children, yield* tasks.get(epic)]) {
    for (const entry of yield* wholeTimeline(tasks, found.id)) {
      if (entry.type !== "attempt") continue;
      const thread = entry.thread === null ? "" : `, thread ${entry.thread.threadId}`;
      lines.push(
        [
          `- ${displayKey(found)} ${entry.phase}: ${entry.outcome}`,
          entry.failure === null ? "" : ` (${entry.failure})`,
          `, ${entry.startedAt ?? "?"} to ${entry.at}`,
          `, server ${entry.version?.server ?? "?"}, skills ${entry.version?.skills ?? "?"}`,
          thread,
        ].join(""),
      );
      if (entry.startedAt === undefined) continue;
      const minutes = Math.round((Date.parse(entry.at) - Date.parse(entry.startedAt)) / 60_000);
      const line =
        entry.phase === "review" || entry.phase === "final-review"
          ? budgets.reviewTimeoutMinutes
          : budgets.buildTimeoutMinutes;
      if (minutes > line) {
        slow.push(`- ${displayKey(found)} ${entry.phase}: ${minutes} min, past ${line}${thread}`);
      }
    }
  }
  return [
    "## Attempts",
    lines.length === 0 ? "None." : lines.join("\n"),
    "## Slow attempts",
    slow.length === 0 ? "None." : slow.join("\n"),
  ].join("\n\n");
});

const everyTask = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  scope: string,
  label: string,
) {
  const found: Array<Task> = [];
  let cursor: string | undefined;
  do {
    const page = yield* tasks.list({
      scope,
      state: "all",
      labels: [label],
      sort: "created",
      limit: 100,
      cursor,
    });
    found.unshift(...page.items.toReversed());
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return found;
});

const wholeTimeline = Effect.fnUntraced(function* (tasks: FactoryTasks["Service"], id: TaskId) {
  const entries: Array<TaskEntry> = [];
  let cursor: string | undefined;
  do {
    const page = yield* tasks.timeline(id, cursor);
    entries.unshift(...page.entries);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return entries;
});

const awaitsApproval = (last: Extract<TaskEntry, { type: "attempt" }>) =>
  last.phase === "triage" && last.outcome === "succeeded";

const commentAnswers = (before: ReadonlyArray<TaskEntry>) => {
  const last = before.findLast((entry) => entry.type === "attempt");
  if (last?.type !== "attempt") return "retry";
  if (last.phase === "session" && last.outcome === "needs-you") return "resolved";
  if (awaitsApproval(last)) return "tap-only";
  return "retry";
};

const answerByComment = Effect.fnUntraced(function* (
  tasks: FactoryTasks["Service"],
  scope: string,
) {
  const { items } = yield* tasks.list({ scope, state: "open", limit: 1000 });
  for (const waiting of items.filter((found) => found.state === "needs-you")) {
    const entries = yield* wholeTimeline(tasks, waiting.id);
    const raisedAt = entries.findLastIndex(
      (entry) => entry.type === "state" && entry.to === "needs-you" && entry.by.kind === "factory",
    );
    const raised = entries[raisedAt];
    if (raised?.by.kind !== "factory") continue;
    const runId = raised.by.runId;
    const choice = commentAnswers(entries.slice(0, raisedAt));
    if (choice === "tap-only") continue;
    const comment = entries
      .slice(raisedAt + 1)
      .find(
        (entry) =>
          entry.type === "comment" && (entry.by.kind === "person" || entry.by.kind === "tracker"),
      );
    if (comment?.type !== "comment") continue;
    const nth = entries.filter(
      (entry) =>
        entry.type === "state" &&
        entry.to === "needs-you" &&
        entry.by.kind === "factory" &&
        entry.by.runId === runId,
    ).length;
    yield* signal(
      { runId, wait: needsYouWait(nth) },
      { choice, reason: comment.body },
      { id: `comment/${comment.id}` },
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("factory could not answer a question with a comment", {
          task: waiting.id,
          error,
        }),
      ),
    );
  }
});

/** Two definitions, since a trigger's payload is its only one. */
export const makeFactoryWorkflows = (deps: FactoryDeps) => {
  const task = taskWorkflow(deps);
  const tick = workflow(
    "factory",
    { version: 1, payload: Tick, triggers: [every("1 minute")], concurrency: 1 },
    Effect.fn("factory.tick")(function* (_tick, run) {
      yield* step(
        "orphans",
        { returns: Schema.Void },
        Effect.gen(function* () {
          yield* Effect.forEach(
            yield* store.entries(ORPHANS, OrphanThread),
            ({ value }) =>
              Effect.flatMap(deps.stopOrphan(value), (stopped) =>
                stopped ? orphan(value).delete : Effect.void,
              ),
            { concurrency: "unbounded", discard: true },
          );
        }),
      );
      yield* step(
        "unsettled",
        { returns: Schema.Void },
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* Effect.forEach(
            yield* store.entries(UNSETTLED, UnsettledThread),
            ({ value }) =>
              Effect.flatMap(deps.settle(value), (done) =>
                done
                  ? unsettled(value).delete
                  : now - value.since > Duration.toMillis(SETTLE_GIVES_UP_AFTER)
                    ? Effect.andThen(
                        Effect.logWarning("factory gave up settling a worker thread", value),
                        unsettled(value).delete,
                      )
                    : Effect.void,
              ),
            { concurrency: "unbounded", discard: true },
          );
        }),
      );
      const projects = yield* step("projects", { returns: Projects }, deps.enabledProjects);
      const mirror = (name: string, sync: typeof TrackerMirror.intake, project: FactoryProject) =>
        step(
          `${name}/${project.id}`,
          { returns: Schema.Void },
          sync(deps.tasks, deps.issues, project).pipe(
            Effect.catch((error) =>
              Effect.logWarning(`factory ${name} failed`, { project: project.id, error }),
            ),
          ),
        );
      for (const project of projects) {
        for (const source of deps.intake) {
          if (!source.enabled(project.settings.intake)) continue;
          yield* step(
            `intake/${source.id}/${project.id}`,
            { returns: Schema.Void },
            FactoryIntake.intake(deps.tasks, source, project, {
              kind: "factory",
              runId: run.id,
            }).pipe(
              Effect.catch((error) =>
                Effect.logWarning("factory intake failed", {
                  project: project.id,
                  source: source.id,
                  error,
                }),
              ),
            ),
          );
        }
        yield* mirror("intake", TrackerMirror.intake, project);
        yield* mirror("reconcile", TrackerMirror.reconcile, project);
        const ready = yield* step(
          `ready/${project.id}`,
          { returns: Ready },
          Effect.map(deps.tasks.dispatchable(project.scope), (tasks) =>
            tasks.map((found) => ({ task: found.id, generation: found.generation })),
          ),
        );
        for (const run of ready) {
          yield* step(
            `start/${run.task}/${run.generation}`,
            { returns: Schema.String },
            Effect.map(start(task, run, { key: taskRunKey(run) }), ({ runId }) => runId),
          );
        }
        yield* step(
          `answers/${project.id}`,
          { returns: Schema.Void },
          answerByComment(deps.tasks, project.scope),
        );
        yield* mirror("mirror", TrackerMirror.send, project);
      }
      return yield* skip("tick");
    }),
  );
  return [tick, task];
};
