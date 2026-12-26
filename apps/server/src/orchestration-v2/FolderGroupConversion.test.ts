import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { convertFolderTags } from "./FolderGroupConversion.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
const layerSettings = ServerSettings.layerTest({ hiddenThreadTags: ["private"] }).pipe(Layer.orDie);
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "folder-group-conversion" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: layerDatabase, runEffectWorker: false, serverSettings: layerSettings },
  ),
  layerSettings,
  layerDatabase,
);

it.effect(
  "turns folder tags into thread groups once per database and leaves hidden tags alone",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const createTagged = (id: string, tag: string) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(id);
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${id}`),
            threadId,
            projectId: ProjectId.make("project:folders"),
            title: id,
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "thread.tag.set",
            commandId: CommandId.make(`tag:${id}`),
            threadId,
            tag,
            tagged: true,
          });
        });
      yield* createTagged("client-thread", "Clients");
      yield* createTagged("private-thread", "private");

      yield* convertFolderTags();

      const shells = (yield* orchestrator.getShellSnapshot()).threads;
      const shell = (id: string) => shells.find((thread) => thread.id === id);
      expect(shell("client-thread")?.group?.name).toBe("Clients");
      expect(shell("client-thread")?.tags ?? []).toEqual([]);
      expect(shell("private-thread")?.group ?? null).toBeNull();
      expect(shell("private-thread")?.tags).toEqual(["private"]);
      const settings = yield* ServerSettings.ServerSettingsService;
      expect((yield* settings.getSettings).threadGroupsEnabled).toBe(true);

      yield* createTagged("later-thread", "Later");
      const sequence = (yield* orchestrator.getShellSnapshot()).snapshotSequence;
      yield* convertFolderTags();
      expect((yield* orchestrator.getShellSnapshot()).snapshotSequence).toBe(sequence);
    }).pipe(Effect.provide(layerTest)),
);
