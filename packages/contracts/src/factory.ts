// Fork-only: the built-in software factory's task model (christinoleo/t3code#85).
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import {
  EnvironmentId,
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import type { IssueState } from "./issue.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PullRequestMergeMethod } from "./pullRequest.ts";

export const TASK_TRACKER_KIND = "t3";

/** A `map` is a wayfinder map: its tickets are its children, and it is never run itself. */
export const TaskKind = Schema.Literals([
  "build",
  "research",
  "grilling",
  "prototype",
  "task",
  "map",
]);
export type TaskKind = typeof TaskKind.Type;

export const TaskState = Schema.Literals([
  "ready",
  "building",
  "reviewing",
  "needs-you",
  "done",
  "dropped",
]);
export type TaskState = typeof TaskState.Type;

/** The one list of states, in workflow order. */
export const TASK_STATES = {
  ready: { category: "open", name: "Ready" },
  building: { category: "open", name: "Building" },
  reviewing: { category: "open", name: "Reviewing" },
  "needs-you": { category: "open", name: "Needs you" },
  done: { category: "closed", name: "Done", closeReason: "completed" },
  dropped: { category: "closed", name: "Dropped", closeReason: "not planned" },
} as const satisfies Record<TaskState, IssueState>;

export const TASK_LABEL = {
  /** Writable: setting it changes the task's kind. */
  kind: (kind: TaskKind) => `kind/${kind}`,
  /** Derived from open blockers, and refused on write. */
  blocked: "blocked",
  /** An epic: its children's work lands on its own branch, and it waits for all of them. */
  integration: "integration",
  /** Keeps a Ready task from being dispatched until Leo removes it. */
  approval: "needs-approval",
  triage: "triage",
  untrusted: "untrusted",
  /** Filed by an epic's retro. */
  selfImprovement: "self-improvement",
  /** Set when filed: once merged, an agent checks its Done means in a real client, as for an epic. */
  ui: "ui",
} as const;

/** An agent thread of a task's current run, on the machine it runs on. */
export const FactoryWorker = Schema.Struct({
  threadId: ThreadId,
  environmentId: EnvironmentId,
  /** The run's step it is, such as `build/1` or `review/2`. */
  step: Schema.String,
  running: Schema.Boolean,
});
export type FactoryWorker = typeof FactoryWorker.Type;

/** A task's open question, on the factory's machine. */
export const FactoryQuestion = Schema.Struct({
  environmentId: EnvironmentId,
  runId: Schema.String,
  /** The session the task opened with the user, where it is answered in place of Workflows. */
  session: Schema.optionalKey(Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId })),
});
export type FactoryQuestion = typeof FactoryQuestion.Type;

export const FactorySourceTask = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  state: TaskState,
  url: Schema.String,
  /** The latest pull request its workers opened. */
  pullRequest: Schema.optionalKey(Schema.String),
  /** Oldest first. */
  workers: Schema.Array(FactoryWorker),
  question: Schema.optionalKey(FactoryQuestion),
});
export type FactorySourceTask = typeof FactorySourceTask.Type;

/**
 * The factory work an agent thread filed: its open tasks, those closed in the last week, and the
 * rest of any tree still open. An epic's children count as filed by whoever filed the epic.
 * A null `threadId` holds the work no thread filed, past Ready, and none of it closed.
 */
export const FactorySourceThread = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  /** The filing thread's machine, which may differ from the factory's. */
  environmentId: EnvironmentId,
  tasks: Schema.Array(FactorySourceTask),
});
export type FactorySourceThread = typeof FactorySourceThread.Type;

export const FactorySources = Schema.Array(FactorySourceThread);
export type FactorySources = typeof FactorySources.Type;

export type FactoryThreadState = "open" | "needs-you";

export const unfiledFactoryWorkers = (sources: FactorySources) =>
  sources
    .filter((source) => source.threadId === null)
    .flatMap((source) =>
      source.tasks.flatMap((task) => {
        const worker = task.workers.at(-1);
        if (worker === undefined) return [];
        const state: FactoryThreadState = task.state === "needs-you" ? "needs-you" : "open";
        return [{ worker, state, question: task.question }];
      }),
    );

export const factoryThreadQuestion = (source: FactorySourceThread | undefined) =>
  source?.tasks.find((task) => task.question !== undefined)?.question;

/** What a thread's row shows of the factory work it filed; null when none of it is open. */
export const factoryThreadState = (
  source: FactorySourceThread | undefined,
): FactoryThreadState | null => {
  const open = source?.tasks.filter((task) => TASK_STATES[task.state].category === "open") ?? [];
  if (open.length === 0) return null;
  return open.some((task) => task.state === "needs-you") ? "needs-you" : "open";
};

/** A call a worker made on its own, kept on the task for audit. */
export const Decision = Schema.Struct({
  what: Schema.String,
  why: Schema.String,
  alternative: Schema.String,
});
export type Decision = typeof Decision.Type;

const budgetFields = {
  build: PositiveInt,
  review: PositiveInt,
  fixRounds: PositiveInt,
  infraRetries: PositiveInt,
  buildTimeoutMinutes: PositiveInt,
  reviewTimeoutMinutes: PositiveInt,
};
const intakeFields = {
  /** Null turns tracker intake off. */
  trackerLabel: Schema.NullOr(TrimmedNonEmptyString),
  ciOnMain: Schema.Boolean,
  externalIssues: Schema.Boolean,
  t3Feedback: Schema.Boolean,
  posthogErrors: Schema.Boolean,
};
const projectFields = {
  enabled: Schema.Boolean,
  /** Intake counts only labels added after it. Kept when the factory is turned off and on again. */
  enabledAt: Schema.NullOr(IsoDateTime),
  /** Null builds with the project's default model. */
  builder: Schema.NullOr(ModelSelection),
  /** Each review picks one at random. */
  reviewers: Schema.Array(ModelSelection),
  /** Added to every worker's brief. */
  instructions: Schema.String,
  mergeMethod: PullRequestMergeMethod,
  /** Run by `sh` on the pull request merged into its base, with the base ref in `$BASE`. Empty skips it. */
  checkCommand: Schema.String,
};

const defaulted = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefault(Effect.succeed(value)));

export const FactoryBudgets = Schema.Struct({
  build: defaulted(budgetFields.build, 2),
  review: defaulted(budgetFields.review, 2),
  fixRounds: defaulted(budgetFields.fixRounds, 2),
  infraRetries: defaulted(budgetFields.infraRetries, 5),
  buildTimeoutMinutes: defaulted(budgetFields.buildTimeoutMinutes, 240),
  reviewTimeoutMinutes: defaulted(budgetFields.reviewTimeoutMinutes, 120),
});
export type FactoryBudgets = typeof FactoryBudgets.Type;

export const FactoryIntake = Schema.Struct({
  trackerLabel: defaulted(intakeFields.trackerLabel, "ready-for-agent"),
  ciOnMain: defaulted(intakeFields.ciOnMain, false),
  externalIssues: defaulted(intakeFields.externalIssues, false),
  t3Feedback: defaulted(intakeFields.t3Feedback, false),
  posthogErrors: defaulted(intakeFields.posthogErrors, false),
});
export type FactoryIntake = typeof FactoryIntake.Type;

export const FactoryProjectSettings = Schema.Struct({
  enabled: defaulted(projectFields.enabled, false),
  enabledAt: defaulted(projectFields.enabledAt, null),
  builder: defaulted(projectFields.builder, null),
  reviewers: defaulted(projectFields.reviewers, []),
  budgets: defaulted(FactoryBudgets, {}),
  instructions: defaulted(projectFields.instructions, ""),
  mergeMethod: defaulted(projectFields.mergeMethod, "squash"),
  checkCommand: defaulted(
    projectFields.checkCommand,
    'vp i && vp run typecheck && vp run check:changed "$BASE"',
  ),
  intake: defaulted(FactoryIntake, {}),
});
export type FactoryProjectSettings = typeof FactoryProjectSettings.Type;

const DEFAULT_FACTORY_PROJECT_SETTINGS: FactoryProjectSettings = Schema.decodeSync(
  FactoryProjectSettings,
)({});

const posthogFields = {
  /** The PostHog project page, such as `https://us.posthog.com/project/12345`. */
  projectUrl: TrimmedString,
  /** A personal API key; only error tracking is read with it. */
  apiKey: TrimmedString.annotateKey({ settingsSecret: true }),
};

export const FactoryPosthog = Schema.Struct({
  projectUrl: defaulted(posthogFields.projectUrl, ""),
  apiKey: defaulted(posthogFields.apiKey, ""),
});
export type FactoryPosthog = typeof FactoryPosthog.Type;

export const FactorySettings = Schema.Struct({
  projects: defaulted(Schema.Record(ProjectId, FactoryProjectSettings), {}),
  posthog: defaulted(Schema.Record(ProjectId, FactoryPosthog), {}),
});
export type FactorySettings = typeof FactorySettings.Type;

export const FactoryProjectSettingsPatch = Schema.Struct({
  ...Struct.map(projectFields, Schema.optionalKey),
  budgets: Schema.optionalKey(Schema.Struct(Struct.map(budgetFields, Schema.optionalKey))),
  intake: Schema.optionalKey(Schema.Struct(Struct.map(intakeFields, Schema.optionalKey))),
});
export type FactoryProjectSettingsPatch = typeof FactoryProjectSettingsPatch.Type;

export const FactorySettingsPatch = Schema.Struct({
  projects: Schema.optionalKey(Schema.Record(ProjectId, FactoryProjectSettingsPatch)),
  posthog: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.Struct(Struct.map(posthogFields, Schema.optionalKey))),
  ),
});
export type FactorySettingsPatch = typeof FactorySettingsPatch.Type;

export const factoryProjectSettingsOf = (
  settings: { readonly factory: FactorySettings },
  projectId: ProjectId,
): FactoryProjectSettings =>
  settings.factory.projects[projectId] ?? DEFAULT_FACTORY_PROJECT_SETTINGS;

/**
 * Applies `ServerSettingsPatch.factory` inside the settings write. Field by field like the rest of
 * settings, except that a builder replaces the stored one (merged, a new model would keep the old
 * model's options), and a stored `enabledAt` wins, so two racing turn-ons keep the first stamp.
 */
export const applyFactorySettingsPatch = (
  current: FactorySettings,
  patch: FactorySettingsPatch,
): FactorySettings => ({
  posthog: {
    ...current.posthog,
    ...Object.fromEntries(
      Object.entries(patch.posthog ?? {}).map(([projectId, fields]) => [
        projectId,
        {
          ...(current.posthog[ProjectId.make(projectId)] ?? { projectUrl: "", apiKey: "" }),
          ...fields,
        },
      ]),
    ),
  },
  projects: {
    ...current.projects,
    ...Object.fromEntries(
      Object.entries(patch.projects ?? {}).map(([projectId, fields]) => {
        const saved = factoryProjectSettingsOf({ factory: current }, ProjectId.make(projectId));
        return [
          projectId,
          {
            ...saved,
            ...fields,
            budgets: { ...saved.budgets, ...fields.budgets },
            intake: { ...saved.intake, ...fields.intake },
            enabledAt: saved.enabledAt ?? fields.enabledAt ?? null,
          },
        ];
      }),
    ),
  },
});

/**
 * The server settings patch for one project's factory. Turning it on also turns on Workflows,
 * which run it, and stamps `enabledAt` the first time. The caller then binds the project to its
 * `t3` scope, which settings cannot do. Null refuses a patch that leaves the factory on with
 * neither a builder nor the project's saved default model.
 */
export const factorySettingsPatch = (
  current: FactoryProjectSettings,
  projectId: ProjectId,
  patch: Omit<FactoryProjectSettingsPatch, "enabledAt">,
  now: string,
  defaultModel: ModelSelection | null,
) => {
  const turnsOn = patch.enabled === true && !current.enabled;
  const stamped = turnsOn && current.enabledAt === null ? { ...patch, enabledAt: now } : patch;
  const enabled = patch.enabled ?? current.enabled;
  const builder = patch.builder === undefined ? current.builder : patch.builder;
  const leavesNoModel =
    enabled &&
    builder === null &&
    defaultModel === null &&
    (turnsOn || (patch.builder === null && current.builder !== null));
  if (leavesNoModel) return null;
  return {
    turnsOn,
    patch: {
      ...(turnsOn ? { workflowsEnabled: true } : {}),
      factory: { projects: { [projectId]: stamped } },
    },
  };
};
