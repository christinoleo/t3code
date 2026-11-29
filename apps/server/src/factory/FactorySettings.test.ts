import { expect, it } from "@effect/vitest";
import {
  type IssueTrackerBindProjectInput,
  type OrchestrationProjectShell,
  ProjectId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { configure } from "./FactorySettings.ts";

const ALPHA = ProjectId.make("alpha");
const NO_DEFAULT = ProjectId.make("no-default");
const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };
const binds: Array<IssueTrackerBindProjectInput> = [];
const SHELLS: Record<string, OrchestrationProjectShell> = {
  [ALPHA]: { id: ALPHA, title: "Alpha" } as OrchestrationProjectShell,
  [NO_DEFAULT]: { id: NO_DEFAULT, title: "No default" } as OrchestrationProjectShell,
};

const layer = Layer.mergeAll(
  ServerSettings.ServerSettingsService.layerTest({
    projectSettingsOverrides: { [ALPHA]: { defaultModelSelection: MODEL } },
  }),
  Layer.mock(ProjectService.ProjectService)({
    getShell: (projectId) => Effect.succeed(Option.fromNullishOr(SHELLS[projectId])),
  }),
  Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({
    bindProject: (input) => Effect.sync(() => void binds.push(input)),
  }),
);

it.effect("turning the factory on binds its queue, turns on Workflows and stamps when, once", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* TestClock.setTime(Date.parse("2026-11-28T10:00:00.000Z"));

    const on = yield* configure(ALPHA, { enabled: true, budgets: { build: 3 } });
    expect(on).toMatchObject({
      enabled: true,
      enabledAt: "2026-11-28T10:00:00.000Z",
      budgets: { build: 3, review: 2 },
      intake: { trackerLabel: "ready-for-agent" },
    });
    expect((yield* settings.getSettings).workflowsEnabled).toBe(true);
    expect(binds).toEqual([{ projectId: ALPHA, binding: { tracker: "t3", scope: "alpha" } }]);

    yield* settings.updateSettings({ workflowsEnabled: false });
    yield* TestClock.setTime(Date.parse("2026-11-28T12:00:00.000Z"));
    yield* configure(ALPHA, { enabled: false });
    const again = yield* configure(ALPHA, { enabled: true, instructions: "Be brief." });
    expect(again).toMatchObject({
      enabledAt: "2026-11-28T10:00:00.000Z",
      budgets: { build: 3 },
      instructions: "Be brief.",
    });
    expect((yield* settings.getSettings).workflowsEnabled).toBe(true);

    yield* configure(ALPHA, { mergeMethod: "rebase" });
    expect(binds).toHaveLength(2);
    expect(
      yield* Effect.flip(configure(ProjectId.make("nowhere"), { enabled: true })),
    ).toMatchObject({ code: "invalid_request" });
  }).pipe(Effect.provide(layer)),
);

it.effect("the factory refuses to be on with no builder and no default model to start", () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(configure(NO_DEFAULT, { enabled: true }));
    expect(refused).toMatchObject({ code: "invalid_request" });
    expect(binds.filter((bind) => bind.projectId === NO_DEFAULT)).toEqual([]);

    expect(yield* configure(NO_DEFAULT, { enabled: true, builder: MODEL })).toMatchObject({
      enabled: true,
      builder: MODEL,
    });
    expect(yield* Effect.flip(configure(NO_DEFAULT, { builder: null }))).toMatchObject({
      code: "invalid_request",
    });
    expect(yield* configure(NO_DEFAULT, { enabled: false, builder: null })).toMatchObject({
      enabled: false,
      builder: null,
    });
  }).pipe(Effect.provide(layer)),
);
