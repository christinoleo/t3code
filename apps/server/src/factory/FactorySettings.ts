import {
  factoryProjectSettingsOf,
  factorySettingsPatch,
  TASK_TRACKER_KIND,
  type FactoryProjectSettingsPatch,
} from "@t3tools/contracts/factory";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettingsService from "../serverSettings.ts";

/**
 * Changes one project's factory settings and returns them. Turning the factory on binds the
 * project's Issues to its queue first, so a binding that fails leaves the factory off.
 */
export const configure = Effect.fn("FactorySettings.configure")(function* (
  projectId: ProjectId,
  patch: FactoryProjectSettingsPatch,
) {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const connections = yield* IssueTrackerConnections.IssueTrackerConnections;
  const project = yield* projects.getShell(projectId);
  if (Option.isNone(project)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `No project ${projectId} on this environment.`,
    });
  }
  const saved = yield* settings.getSettings;
  const current = factoryProjectSettingsOf(saved, projectId);
  const next = factorySettingsPatch(
    current,
    projectId,
    patch,
    resolveProjectSettings(saved, projectId, project.value).settings.defaultModelSelection,
  );
  if (next === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "The factory would have no model to start agents with: set `builder`, or give the project a default model first.",
    });
  }
  if (next.turnsOn) {
    yield* connections.bindProject({
      projectId,
      binding: { tracker: IssueTrackerKind.make(TASK_TRACKER_KIND), scope: projectId },
    });
  }
  return factoryProjectSettingsOf(yield* settings.updateSettings(next.patch), projectId);
});
