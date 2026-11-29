import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type { ProcessRunner } from "../processRunner.ts";

const CHECK_TIMEOUT = Duration.hours(2);
const CHECK_OUTPUT_TAIL_CHARS = 20_000;

export const runMergedCheck = <E>(
  git: (cwd: string, args: ReadonlyArray<string>) => Effect.Effect<string, E>,
  processes: ProcessRunner["Service"],
  input: {
    readonly checkout: string;
    readonly scratch: string;
    readonly baseRef: string;
    readonly headRef: string;
    readonly command: string;
  },
) =>
  Effect.acquireUseRelease(
    git(input.checkout, ["worktree", "add", "--detach", input.scratch, input.baseRef]),
    () =>
      Effect.gen(function* () {
        // Left uncommitted, so the merge needs no committer identity; check:changed counts it.
        yield* git(input.scratch, ["merge", "--no-commit", "--no-ff", input.headRef]);
        const result = yield* processes.run({
          command: "sh",
          args: ["-c", `exec 2>&1\n${input.command}`],
          cwd: input.scratch,
          env: { BASE: input.baseRef },
          timeout: CHECK_TIMEOUT,
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
        });
        return result.timedOut
          ? { passed: false, output: `Still running after ${Duration.format(CHECK_TIMEOUT)}.` }
          : { passed: result.code === 0, output: result.stdout.slice(-CHECK_OUTPUT_TAIL_CHARS) };
      }),
    () => Effect.ignore(git(input.checkout, ["worktree", "remove", "--force", input.scratch])),
  );
