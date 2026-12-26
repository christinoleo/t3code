import { EnvironmentId, EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";

export const layerEnvironment = (environmentId: string, label = "Test") =>
  Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make(environmentId)),
      getDescriptor: Effect.succeed({
        environmentId: EnvironmentId.make(environmentId),
        label,
        platform: { os: "linux", arch: "x64" },
        serverVersion: "0.0.0",
        capabilities: { repositoryIdentity: false },
      }),
    }),
  );

export interface SeededProject {
  readonly id: string;
  readonly title: string;
}

/** The project store on the provided database, with these projects created in it. */
export const layerProjects = (projects: ReadonlyArray<SeededProject>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      for (const [index, project] of projects.entries()) {
        yield* store.apply({
          sequence: index + 1,
          eventId: EventId.make(`seed:project:${project.id}`),
          aggregateKind: "project",
          aggregateId: ProjectId.make(project.id),
          occurredAt: "2026-11-28T00:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId: ProjectId.make(project.id),
            title: project.title,
            workspaceRoot: `/work/${project.id}`,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-11-28T00:00:00.000Z",
            updatedAt: "2026-11-28T00:00:00.000Z",
          },
        });
      }
    }),
  ).pipe(Layer.provideMerge(ProjectStore.layer));
