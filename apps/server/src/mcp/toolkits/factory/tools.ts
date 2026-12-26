import { FactoryProjectSettings, FactoryProjectSettingsPatch } from "@t3tools/contracts/factory";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as IssueTrackerConnections from "../../../issue/IssueTrackerConnections.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Fork-only (christinoleo/t3code#85). */
const FactoryConfigureTool = Tool.make("factory_configure", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    ProjectStore.ProjectStoreV2,
    Settings.ServerSettingsService,
    IssueTrackerConnections.IssueTrackerConnections,
  ],
  description:
    "Read or change a project's software factory, which builds its T3 tasks into merged PRs. `enabled: true` also turns on Workflows and shows the project's T3 tasks in Issues; false starts no new tasks while running ones finish. Omitted fields are unchanged; with only `projectId` it reads. Live full-access or default caller thread only.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    ...FactoryProjectSettingsPatch.fields,
  }),
  success: FactoryProjectSettings,
}).annotate(Tool.Destructive, true);

export const FactoryToolkit = Toolkit.make(FactoryConfigureTool);
