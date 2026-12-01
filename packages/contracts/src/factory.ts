// Fork-only: the built-in software factory's task model (christinoleo/t3code#85).
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { PositiveInt, ProjectId } from "./baseSchemas.ts";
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
  // Nothing sets it now; tasks the first factory left there still read.
  "needs-you": { category: "open", name: "Needs you" },
  done: { category: "closed", name: "Done", closeReason: "completed" },
  dropped: { category: "closed", name: "Dropped", closeReason: "not planned" },
} as const satisfies Record<TaskState, IssueState>;

export const TASK_LABEL = {
  /** Writable: setting it changes the task's kind. */
  kind: (kind: TaskKind) => `kind/${kind}`,
  /** Derived from open blockers, and refused on write. */
  blocked: "blocked",
} as const;

const budgetFields = {
  /** Review rounds that send the builder back to fix, before the run asks Retry or Drop. */
  fixRounds: PositiveInt,
  /** Free retries on the same thread for a turn that died or a git or host hiccup. */
  infraRetries: PositiveInt,
  buildTimeoutMinutes: PositiveInt,
  reviewTimeoutMinutes: PositiveInt,
  checksTimeoutMinutes: PositiveInt,
};
const projectFields = {
  enabled: Schema.Boolean,
  builder: Schema.NullOr(ModelSelection).annotate({
    description: "Builds each task. Null uses the project's default model.",
  }),
  reviewer: Schema.NullOr(ModelSelection).annotate({
    description:
      "Reviews each pull request in a thread of its own. Null uses the builder's model, or the project's default model when the builder is null too.",
  }),
  mergeMethod: PullRequestMergeMethod,
  /** Run by `sh` on the pull request merged into its base, with the base ref in `$BASE`. Empty skips it. */
  checkCommand: Schema.String,
};

const defaulted = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefault(Effect.succeed(value)));

export const FactoryBudgets = Schema.Struct({
  fixRounds: defaulted(budgetFields.fixRounds, 2),
  infraRetries: defaulted(budgetFields.infraRetries, 3),
  buildTimeoutMinutes: defaulted(budgetFields.buildTimeoutMinutes, 240),
  reviewTimeoutMinutes: defaulted(budgetFields.reviewTimeoutMinutes, 120),
  checksTimeoutMinutes: defaulted(budgetFields.checksTimeoutMinutes, 120),
});
export type FactoryBudgets = typeof FactoryBudgets.Type;

export const FactoryProjectSettings = Schema.Struct({
  enabled: defaulted(projectFields.enabled, false),
  builder: defaulted(projectFields.builder, null),
  reviewer: defaulted(projectFields.reviewer, null),
  budgets: defaulted(FactoryBudgets, {}),
  mergeMethod: defaulted(projectFields.mergeMethod, "squash"),
  checkCommand: defaulted(
    projectFields.checkCommand,
    'vp i && vp run typecheck && vp run check:changed "$BASE"',
  ),
});
export type FactoryProjectSettings = typeof FactoryProjectSettings.Type;

const DEFAULT_FACTORY_PROJECT_SETTINGS: FactoryProjectSettings = Schema.decodeSync(
  FactoryProjectSettings,
)({});

export const FactorySettings = Schema.Struct({
  projects: defaulted(Schema.Record(ProjectId, FactoryProjectSettings), {}),
});
export type FactorySettings = typeof FactorySettings.Type;

export const FactoryProjectSettingsPatch = Schema.Struct({
  ...Struct.map(projectFields, Schema.optionalKey),
  budgets: Schema.optionalKey(Schema.Struct(Struct.map(budgetFields, Schema.optionalKey))),
});
export type FactoryProjectSettingsPatch = typeof FactoryProjectSettingsPatch.Type;

export const FactorySettingsPatch = Schema.Struct({
  projects: Schema.optionalKey(Schema.Record(ProjectId, FactoryProjectSettingsPatch)),
});
export type FactorySettingsPatch = typeof FactorySettingsPatch.Type;

export const factoryProjectSettingsOf = (
  settings: { readonly factory: FactorySettings },
  projectId: ProjectId,
): FactoryProjectSettings =>
  settings.factory.projects[projectId] ?? DEFAULT_FACTORY_PROJECT_SETTINGS;

/**
 * Applies `ServerSettingsPatch.factory` inside the settings write. Field by field like the rest of
 * settings, except that a model replaces the stored one: merged, a new model would keep the old
 * model's options.
 */
export const applyFactorySettingsPatch = (
  current: FactorySettings,
  patch: FactorySettingsPatch,
): FactorySettings => ({
  projects: {
    ...current.projects,
    ...Object.fromEntries(
      Object.entries(patch.projects ?? {}).map(([projectId, fields]) => {
        const saved = factoryProjectSettingsOf({ factory: current }, ProjectId.make(projectId));
        return [
          projectId,
          { ...saved, ...fields, budgets: { ...saved.budgets, ...fields.budgets } },
        ];
      }),
    ),
  },
});

/**
 * The server settings patch for one project's factory. Turning it on also turns on Workflows,
 * which run it. The caller then binds the project to its `t3` scope, which settings cannot do.
 * Null refuses a patch that leaves the factory on with neither a builder nor the project's saved
 * default model.
 */
export const factorySettingsPatch = (
  current: FactoryProjectSettings,
  projectId: ProjectId,
  patch: FactoryProjectSettingsPatch,
  defaultModel: ModelSelection | null,
) => {
  const turnsOn = patch.enabled === true && !current.enabled;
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
      factory: { projects: { [projectId]: patch } },
    },
  };
};
