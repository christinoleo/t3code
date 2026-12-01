import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { runMergedCheck } from "./mergedCheck.ts";

class GitFailed extends Schema.TaggedError<GitFailed>()("GitFailed", {
  message: Schema.String,
}) {}

const repo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const root = yield* fs.makeTempDirectoryScoped();
  const checkout = path.join(root, "checkout");
  yield* fs.makeDirectory(checkout);
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    Effect.flatMap(
      Effect.orDie(processes.run({ command: "git", args, cwd })),
      (result): Effect.Effect<string, GitFailed> =>
        result.code === 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(new GitFailed({ message: result.stderr })),
    );
  const commit = Effect.fnUntraced(function* (file: string, content = `${file}\n`) {
    yield* fs.writeFileString(path.join(checkout, file), content);
    yield* git(checkout, ["add", file]);
    yield* git(checkout, ["commit", "--quiet", "-m", file]);
  });
  yield* git(checkout, ["init", "--quiet", "--initial-branch", "main"]);
  yield* git(checkout, ["config", "user.email", "test@example.com"]);
  yield* git(checkout, ["config", "user.name", "Test"]);
  yield* commit("forked.txt");
  yield* git(checkout, ["checkout", "--quiet", "-b", "feature"]);
  yield* commit("feature.txt");
  yield* git(checkout, ["checkout", "--quiet", "main"]);
  yield* commit("landed.txt");
  const check = (command: string) =>
    runMergedCheck(git, processes, {
      checkout,
      scratch: path.join(root, "scratch"),
      baseRef: "refs/heads/main",
      headRef: "refs/heads/feature",
      command,
    });
  return { check, commit, worktrees: git(checkout, ["worktree", "list", "--porcelain"]) };
});

const layer = Layer.provideMerge(ProcessRunner.layer, NodeServices.layer);

it.effect("runs the command on the head merged into the current base, then removes it", () =>
  Effect.gen(function* () {
    const { check, worktrees } = yield* repo;

    const result = yield* check('cat landed.txt feature.txt && echo "base=$BASE" && echo oops >&2');

    expect(result).toEqual({
      passed: true,
      output: "landed.txt\nfeature.txt\nbase=refs/heads/main\noops\n",
    });
    expect(yield* worktrees).not.toContain("scratch");
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.effect("a command that exits non-zero fails the check with its output", () =>
  Effect.gen(function* () {
    const { check, worktrees } = yield* repo;

    const result = yield* check("echo 'type error in a.ts' >&2; exit 2");

    expect(result).toEqual({ passed: false, output: "type error in a.ts\n" });
    expect(yield* worktrees).not.toContain("scratch");
  }).pipe(Effect.provide(layer), Effect.scoped),
);

it.effect("a head that conflicts with the base fails the check, naming the files", () =>
  Effect.gen(function* () {
    const { check, commit, worktrees } = yield* repo;
    yield* commit("feature.txt", "landed first\n");

    const result = yield* check("exit 0");

    expect(result).toEqual({
      passed: false,
      output: "It does not merge into the base cleanly. Conflicts:\nfeature.txt",
    });
    expect(yield* worktrees).not.toContain("scratch");
  }).pipe(Effect.provide(layer), Effect.scoped),
);
