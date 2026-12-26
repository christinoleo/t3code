import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { FactorySettings } from "@t3tools/contracts/factory";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as FactoryFixtures from "../../testkit/FactoryFixtures.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FactoryTasks from "./FactoryTasks.ts";
import { configure } from "./FactorySettings.ts";
import * as TaskTracker from "./TaskTracker.ts";

const ALPHA = ProjectId.make("alpha");
const NO_DEFAULT = ProjectId.make("no-default");
const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };
const T3_BINDING = { tracker: "t3", scope: "alpha" };

const registry = Layer.effect(
  IssueTrackerRegistry.IssueTrackerRegistry,
  Effect.map(TaskTracker.make, (api) => IssueTrackerRegistry.fromTrackers([api])),
).pipe(Layer.provide(FactoryTasks.layer));
const secrets = ServerSecretStore.layer.pipe(
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-factory-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const layer = Layer.mergeAll(
  ServerSettings.ServerSettingsService.layerTest({
    projectSettingsOverrides: { [ALPHA]: { defaultModelSelection: MODEL } },
  }),
  IssueTrackerConnections.layer.pipe(
    Layer.provide(Layer.mergeAll(registry, secrets, NodeCrypto.layer)),
  ),
).pipe(
  Layer.provideMerge(IssueTrackerBindings.layer),
  Layer.provideMerge(
    Layer.merge(
      FactoryFixtures.layerEnvironment("env"),
      FactoryFixtures.layerProjects([
        { id: ALPHA, title: "Alpha" },
        { id: NO_DEFAULT, title: "No default" },
      ]),
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const bindingOf = (projectId: ProjectId) =>
  Effect.flatMap(IssueTrackerBindings.IssueTrackerBindingsRepository, (bindings) =>
    Effect.map(bindings.list(projectId), (all) => all.get(projectId) ?? null),
  );
const unbind = (projectId: ProjectId) =>
  Effect.flatMap(IssueTrackerBindings.IssueTrackerBindingsRepository, (bindings) =>
    bindings.set({ projectId, binding: null, updatedAt: "2026-11-28T00:00:00.000Z" }),
  );

it.effect("turning the factory on binds its queue and turns on Workflows", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;

    const on = yield* configure(ALPHA, { enabled: true, budgets: { fixRounds: 3 } });
    expect(on).toMatchObject({ enabled: true, budgets: { fixRounds: 3, infraRetries: 3 } });
    expect((yield* settings.getSettings).workflowsEnabled).toBe(true);
    expect(yield* bindingOf(ALPHA)).toMatchObject(T3_BINDING);

    yield* settings.updateSettings({ workflowsEnabled: false });
    yield* configure(ALPHA, { enabled: false });
    yield* unbind(ALPHA);
    const again = yield* configure(ALPHA, { enabled: true, reviewer: MODEL });
    expect(again).toMatchObject({ budgets: { fixRounds: 3 }, reviewer: MODEL });
    expect((yield* settings.getSettings).workflowsEnabled).toBe(true);
    expect(yield* bindingOf(ALPHA)).toMatchObject(T3_BINDING);

    yield* unbind(ALPHA);
    yield* configure(ALPHA, { mergeMethod: "rebase" });
    expect(yield* bindingOf(ALPHA)).toBeNull();
    expect(
      yield* Effect.flip(configure(ProjectId.make("nowhere"), { enabled: true })),
    ).toMatchObject({ code: "invalid_request" });
  }).pipe(Effect.provide(layer)),
);

const decodeSettings = Schema.decodeUnknownSync(FactorySettings);

it("settings saved by the first factory still decode", () => {
  const saved = decodeSettings({
    projects: {
      alpha: {
        enabled: true,
        enabledAt: "2026-11-28T10:00:00.000Z",
        reviewers: [MODEL],
        instructions: "Be brief.",
        intake: { trackerLabel: "ready-for-agent", ciOnMain: true },
        budgets: { build: 3, fixRounds: 4 },
      },
    },
    posthog: { alpha: { projectUrl: "https://us.posthog.com/project/1", apiKey: "" } },
  });
  expect(saved.projects[ALPHA]).toMatchObject({
    enabled: true,
    reviewer: null,
    budgets: { fixRounds: 4, infraRetries: 3 },
  });
});

it.effect("the factory refuses to be on with no builder and no default model to start", () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(configure(NO_DEFAULT, { enabled: true }));
    expect(refused).toMatchObject({ code: "invalid_request" });
    expect(yield* bindingOf(NO_DEFAULT)).toBeNull();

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
