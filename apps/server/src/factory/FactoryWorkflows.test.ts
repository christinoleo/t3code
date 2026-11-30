import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import type { SourceUpdateRun } from "../sourceUpdate/sourceUpdateRun.ts";
import { redeployFrom } from "./FactoryWorkflows.ts";

const services = ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer));

const builtBehind = (pushed: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ProcessRunner.ProcessRunner;
    const root = yield* fs.makeTempDirectoryScoped();
    const [origin, other, checkout] = ["origin.git", "other", "checkout"].map((name) =>
      path.join(root, name),
    ) as [string, string, string];
    const git = (cwd: string, args: ReadonlyArray<string>) =>
      Effect.map(Effect.orDie(processes.run({ command: "git", args, cwd })), (result) =>
        result.stdout.trim(),
      );
    yield* git(root, ["init", "--quiet", "--bare", "--initial-branch", "main", origin]);
    yield* git(root, ["clone", "--quiet", origin, other]);
    const author = ["-c", "user.email=test@example.com", "-c", "user.name=Test"];
    const commit = Effect.fnUntraced(function* (file: string) {
      yield* fs.makeDirectory(path.dirname(path.join(other, file)), { recursive: true });
      yield* fs.writeFileString(path.join(other, file), `${file}\n`);
      yield* git(other, ["add", file]);
      yield* git(other, [...author, "commit", "--quiet", "-m", file]);
      yield* git(other, ["push", "--quiet", "origin", "HEAD:main"]);
    });
    yield* commit("README.md");
    yield* git(root, ["clone", "--quiet", origin, checkout]);
    for (const file of pushed) yield* commit(file);
    return {
      checkout,
      builtHead: yield* git(checkout, ["rev-parse", "HEAD"]),
      git: (args: ReadonlyArray<string>) =>
        Effect.orDie(processes.run({ command: "git", args: ["-C", checkout, ...args] })),
    };
  });

const source = (over: Partial<SourceUpdateRun>): SourceUpdateRun => ({
  checkout: "/src/t3code",
  builtHead: "built0",
  git: () => Effect.die("no git here"),
  systemdUnavailableReason: Effect.succeed(null),
  updateRunning: Effect.succeed(false),
  log: Effect.succeed(""),
  hasActiveRun: Effect.succeed(false),
  launch: () => Effect.succeed({ _tag: "started" }),
  stop: Effect.die("no stop here"),
  ...over,
});

it.effect.each([
  [["docs/user/factory.md", "apps/web/src/App.tsx"], false],
  [["docs/user/factory.md", "apps/server/src/factory/factoryWorkflow.ts"], true],
  [["apps/server/src/workflows/workflow.ts"], true],
  [["workflow/skills/ak/maestro-worker/SKILL.md"], true],
] as const)("origin/main with %j changes the factory's own code: %s", ([pushed, behind]) =>
  Effect.gen(function* () {
    const built = yield* builtBehind(pushed);
    const redeploy = redeployFrom(source({ builtHead: built.builtHead, git: built.git }));
    expect(yield* redeploy.behind).toBe(behind);
  }).pipe(Effect.provide(services), Effect.scoped),
);

it.effect("a redeploy waits while a turn runs here, then leaves upstream alone", () =>
  Effect.gen(function* () {
    const launched: Array<Parameters<SourceUpdateRun["launch"]>[0]> = [];
    let active = true;
    const redeploy = redeployFrom(
      source({
        hasActiveRun: Effect.sync(() => active),
        launch: (run) => Effect.sync(() => launched.push(run)).pipe(Effect.as({ _tag: "started" })),
      }),
    );

    expect(yield* redeploy.start("run-1")).toEqual({ _tag: "busy" });
    expect(launched).toEqual([]);
    active = false;
    expect(yield* redeploy.start("run-1")).toEqual({ _tag: "started" });
    expect(launched).toEqual([{ runId: "run-1", upstream: "leave" }]);
  }),
);

it.effect("a redeploy reads only its own run's outcome from the update log", () =>
  Effect.gen(function* () {
    const log = (text: string, running = false) =>
      redeployFrom(source({ log: Effect.succeed(text), updateRunning: Effect.succeed(running) }));

    expect(yield* log("[source-update] started run-1\nvp run build\n", true).result("run-1")).toBe(
      null,
    );
    expect(
      yield* log(
        "[source-update] started run-1\nerror TS1005\n[source-update] failed run-1 2026-11-30T10:00:00Z Failed while building the server (exit 1).\n",
      ).result("run-1"),
    ).toEqual({
      succeeded: false,
      message: "Failed while building the server (exit 1).",
      logTail:
        "[source-update] started run-1\nerror TS1005\n[source-update] failed run-1 2026-11-30T10:00:00Z Failed while building the server (exit 1).",
    });
    expect(yield* log("[source-update] started run-2\n").result("run-1")).toMatchObject({
      succeeded: false,
      message: "Another update replaced its log before it finished.",
    });
  }),
);
