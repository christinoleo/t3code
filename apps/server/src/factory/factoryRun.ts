// One durable run per task: build, wait for checks, review, check the merge, merge. Judgment
// lives in the worker and reviewer skills; their questions to Leo are their own, in their chats.
import { FactoryProjectSettings, TASK_TRACKER_KIND, TaskState } from "@t3tools/contracts/factory";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { pullRequests } from "../workflows/forgeApi.ts";
import { issueReference, noteReference } from "../workflows/runReferences.ts";
import { step, stop, subject, tags, title, workflow } from "../workflows/workflow.ts";
import { agent, type AgentOptions, type AgentThread, ask } from "../workflows/workflowAgent.ts";
import type { AgentLaunch } from "../workflows/WorkflowAgents.ts";

export const FACTORY_WORKFLOW = "factory";
export const MAIN = "main";
// A builder and a reviewer each per run, on this machine.
const RUNS_AT_ONCE = 3;

export const TaskKey = Schema.Struct({
  scope: Schema.String,
  number: Schema.Int,
  generation: Schema.Int,
});
export type TaskKey = typeof TaskKey.Type;

export const TaskFacts = Schema.Struct({
  generation: Schema.Int,
  state: TaskState,
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  createdAt: Schema.String,
  /** The chat here that filed the task, whose subagents its agents are. */
  filedBy: Schema.NullOr(Schema.String),
});
export type TaskFacts = typeof TaskFacts.Type;

const Built = Schema.Struct({ pullRequest: Schema.String });
/** A task too big for one PR, filed as smaller tasks instead, by their keys. */
const Split = Schema.Struct({ split: Schema.NonEmptyArray(Schema.String) });
const Review = Schema.Struct({
  verdict: Schema.Literals(["approve", "changes"]),
  /** What to change, for `changes`. */
  changes: Schema.String,
});
const Handoff = Schema.Struct({ handoff: Schema.String });
const CheckResult = Schema.Struct({ passed: Schema.Boolean, output: Schema.String });

export class FactoryStepError extends Schema.TaggedError<FactoryStepError>()("FactoryStepError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

type Outside<A> = Effect.Effect<A, FactoryStepError>;

/** What the run asks of the world outside the engine. */
export interface FactoryDeps {
  /** Null once the task is gone. */
  readonly task: (key: TaskKey) => Outside<TaskFacts | null>;
  /** False when the task's state or generation no longer allows the move, as after a drop. */
  readonly move: (
    key: TaskKey,
    to: TaskState,
    runId: string,
    reason: string | undefined,
  ) => Outside<boolean>;
  readonly settings: (scope: string) => Outside<FactoryProjectSettings>;
  /** The base branch's head on origin, fetched now. */
  readonly baseHead: (scope: string) => Outside<string>;
  /** The check command on the branch merged into the base's current head. */
  readonly checkMerged: (input: {
    readonly scope: string;
    readonly branch: string;
    readonly command: string;
  }) => Outside<typeof CheckResult.Type>;
  readonly threadGone: (thread: AgentThread) => Outside<boolean>;
}

const displayKey = (number: number) => `T3-${number}`;
/** Unique across stores and revivals, so a reused key never builds on another task's branch. */
const taskBranch = (key: TaskKey, createdAt: string) =>
  `factory/${displayKey(key.number)}-${Date.parse(createdAt).toString(36)}${key.generation === 0 ? "" : `-g${key.generation}`}`;

const minutes = (value: number) => Duration.minutes(value);
/** The task as an issue of its project's `t3` tracker, as its issue view names it. */
export const taskIssue = (key: Pick<TaskKey, "scope" | "number">) => ({
  projectId: ProjectId.make(key.scope),
  tracker: IssueTrackerKind.make(TASK_TRACKER_KIND),
  host: TASK_TRACKER_KIND,
  scope: key.scope,
  key: String(key.number),
});
/** Finds a task's runs whatever their subject. */
export const taskTag = (key: Pick<TaskKey, "scope" | "number">) =>
  `task:${key.scope}:${key.number}`;

export const makeFactoryRun = (deps: FactoryDeps) =>
  workflow(
    FACTORY_WORKFLOW,
    {
      // The first factory's per-minute tick was `factory` at version 1.
      version: 2,
      payload: TaskKey,
      returns: Schema.String,
      concurrency: RUNS_AT_ONCE,
      asks: { stuck: "Factory task stuck" },
    },
    (key, run) =>
      Effect.gen(function* () {
        // The task's issue view lists the run from its start, whatever the run is about.
        const task = yield* step(
          "task",
          { returns: Schema.NullOr(TaskFacts) },
          Effect.tap(deps.task(key), (facts) =>
            facts === null ? Effect.void : noteReference(issueReference(taskIssue(key))),
          ),
        );
        if (task === null || task.generation !== key.generation || task.state !== "ready") {
          return yield* stop("The task was gone, revived or no longer Ready.");
        }
        const name = displayKey(key.number);
        yield* title(`${name}: ${task.title}`);
        // The run is about the chat that filed the task, so it shows on that chat.
        yield* subject(task.filedBy === null ? task.url : { threadId: task.filedBy });
        yield* tags([taskTag(key)]);
        const settings = yield* step(
          "settings",
          { returns: FactoryProjectSettings },
          deps.settings(key.scope),
        );
        const { budgets } = settings;
        const branch = taskBranch(key, task.createdAt);
        const issue = { project: key.scope, url: task.url };
        const links = (pr: string | undefined) => [
          { label: name, url: task.url },
          ...(pr === undefined ? [] : [{ label: "Pull request", url: pr }]),
        ];
        let moves = 0;
        const move = (to: TaskState, reason?: string) =>
          Effect.flatMap(
            step(
              `move/${moves++}/${to}`,
              { returns: Schema.Boolean },
              deps.move(key, to, run.id, reason),
            ),
            (moved) => (moved ? Effect.void : stop(`${name} was dropped or revived meanwhile.`)),
          );
        let asked = 0;
        /** The one question the run asks itself. Drop ends the run. */
        const retryOrDrop = Effect.fn("factory.retryOrDrop")(function* (
          problem: string,
          pr: string | undefined,
        ) {
          const answer = yield* ask(`stuck/${asked++}`, {
            title: `${name} is stuck: ${problem}`,
            kind: "stuck",
            links: links(pr),
            choices: [
              {
                value: "Retry",
                description:
                  "Tries again, on the same thread where there is one. Nothing else changes.",
              },
              { value: "Drop", description: "Drops the task. Its branch and pull request stay." },
            ],
          });
          // A question withdrawn unanswered is not a decision to drop.
          if (Option.isNone(answer) || answer.value.choice === "Retry") return;
          yield* move("dropped", problem);
          return yield* stop(`Dropped: ${problem}`);
        });
        /** A step that touches git or the host: retried free, then Retry or Drop. */
        const hiccupProof = Effect.fn("factory.hiccupProof")(function* <A, I>(
          label: string,
          returns: Schema.Codec<A, I>,
          effect: Outside<A>,
        ) {
          for (let attempt = 0; ; attempt++) {
            const tried = yield* step.try(
              `${label}/${attempt}`,
              { returns, retry: { times: budgets.infraRetries } },
              effect,
            );
            if (tried.outcome === "done") return tried.value;
            yield* retryOrDrop(`${label} failed: ${tried.reason}`, undefined);
          }
        });

        /**
         * One agent's job to its result. A turn that died or never started is retried free, on the
         * same thread once there is one; anything else, a misconfigured start included, asks Retry
         * or Drop. A thread that is gone hands off to a new one, through a handoff written with the
         * `handoff` skill.
         */
        const job = Effect.fn("factory.job")(function* <A, I>(
          label: string,
          spec: {
            readonly fresh: Omit<AgentOptions<A, I>, "returns" | "timeout" | "thread">;
            readonly thread: AgentThread | undefined;
            readonly prompt: string;
            readonly returns: Schema.Codec<A, I>;
            readonly timeoutMinutes: number;
            readonly pr: string | undefined;
          },
        ) {
          let thread = spec.thread;
          let prompt = spec.prompt;
          let handoff = "";
          let freeRetries = budgets.infraRetries;
          for (let attempt = 0; ; attempt++) {
            const at = `${label}/${attempt}`;
            const timing = { returns: spec.returns, timeout: minutes(spec.timeoutMinutes) };
            const result = yield* agent.try(
              at,
              thread === undefined
                ? { ...spec.fresh, ...timing, brief: `${spec.fresh.brief}${handoff}` }
                : { ...timing, thread, brief: prompt },
            );
            if (result.outcome === "done") return result;
            thread = result.thread ?? thread;
            if (result.cause === "unstarted" && freeRetries-- > 0) {
              // The turn never ran, so its instructions never arrived: the same ones go again.
            } else if (result.cause === "died" && (freeRetries -= 2) >= 0) {
              // Two retries: the engine has already tried a turn that died once more itself.
              prompt = `Your last turn ended before you finished (${result.reason}). Pick up where you left off, and submit your result with \`t3_submit_output\`.`;
            } else {
              yield* retryOrDrop(result.reason, spec.pr);
              freeRetries = budgets.infraRetries;
              prompt = `Leo asked to retry after: ${result.reason}\nPick up where you left off, and submit your result with \`t3_submit_output\`.`;
            }
            if (thread === undefined) continue;
            const gone = thread;
            if (!(yield* hiccupProof(`${at}/gone`, Schema.Boolean, deps.threadGone(gone))))
              continue;
            let written: string | undefined;
            for (let tried = 0; written === undefined; tried++) {
              const wrote = yield* agent.try(`${at}/handoff/${tried}`, {
                project: key.scope,
                title: `${name} handoff`,
                returns: Handoff,
                brief: [
                  `The agent working on ${name} (${task.url}) in thread ${gone.threadId} is gone. Use the \`handoff\` skill to write the handoff the next agent needs, from what survives:`,
                  `- the task, with \`read_issue\`;`,
                  `- branch \`${branch}\` on origin${spec.pr === undefined ? "" : `, and its pull request ${spec.pr}`};`,
                  `- thread ${gone.threadId}'s transcript, if \`t3_thread_read\` still reads it.`,
                  `Change nothing. Submit the handoff document with \`t3_submit_output\`.`,
                ].join("\n"),
              });
              if (wrote.outcome === "done") written = wrote.value.handoff;
              else yield* retryOrDrop(`its handoff could not be written: ${wrote.reason}`, spec.pr);
            }
            handoff = `\n\n## Handoff from the previous agent\n\n${written}`;
            thread = undefined;
          }
        });

        // No local branch name: a turn that dies is tried again on a new thread, and so is a
        // handoff, and a worktree cannot reuse the name of a branch that still lives.
        const builder = {
          project: key.scope,
          title: `${name} build: ${task.title}`,
          issue,
          ...(settings.builder === null ? {} : { model: settings.builder }),
          workspace: { type: "worktree", baseRef: MAIN, startFromOrigin: true },
          brief: [
            `Use the \`maestro-worker\` skill to build ${name}: ${task.title}`,
            `Task: ${task.url}`,
            `Branch: \`${branch}\` on origin. Your worktree is on a local branch of its own, from origin/${MAIN}. Push with \`git push origin HEAD:${branch}\`, and open the pull request from \`${branch}\` against ${MAIN} unless one is open.`,
            `Submit with \`t3_submit_output\`: the pull request's URL, or the keys of the tasks you split it into.`,
            ``,
            task.body,
          ].join("\n"),
        } satisfies AgentOptions<unknown, unknown> & AgentLaunch;
        const buildTimeout = budgets.buildTimeoutMinutes;
        const reviewerModel = settings.reviewer ?? settings.builder;

        yield* move("building");
        const first = yield* job("build", {
          fresh: builder,
          thread: undefined,
          prompt: "",
          returns: Schema.Union([Built, Split]),
          timeoutMinutes: buildTimeout,
          pr: undefined,
        });
        if ("split" in first.value) {
          const parts = first.value.split.join(", ");
          yield* move("done", `Split into ${parts}.`);
          return `split into ${parts}`;
        }
        let built = { thread: first.thread, value: first.value };
        let pr = built.value.pullRequest;
        let reviewer: AgentThread | undefined;
        let fixRounds = 0;
        for (let round = 0; ; round++) {
          const standing = yield* pullRequests.wait(
            `checks/${round}`,
            { project: key.scope, url: pr },
            { until: "checks", timeout: minutes(budgets.checksTimeoutMinutes) },
          );
          let problem: string | undefined;
          if (Option.isNone(standing)) {
            problem = `its checks still ran after ${budgets.checksTimeoutMinutes} minutes`;
            yield* retryOrDrop(problem, pr);
            continue;
          }
          if (standing.value.state === "merged") break;
          if (standing.value.state === "closed") {
            problem = `${pr} was closed. Reopen it, or open another, and submit its URL.`;
          } else if (standing.value.checks === "failing") {
            problem = `The checks on ${pr} failed. Fix them on the same branch and push.`;
          } else {
            yield* move("reviewing");
            const reviewedBase = yield* hiccupProof(
              `base/${round}`,
              Schema.String,
              deps.baseHead(key.scope),
            );
            const review = yield* job(`review/${round}`, {
              fresh: {
                project: key.scope,
                title: `${name} review: ${task.title}`,
                issue,
                ...(reviewerModel === null ? {} : { model: reviewerModel }),
                workspace: { type: "worktree", baseRef: branch, startFromOrigin: true },
                brief: [
                  `Use the \`maestro-reviewer\` skill to review ${pr} for ${name}: ${task.title}`,
                  `Task: ${task.url}`,
                  `Your worktree is at origin/${branch}. Do not merge: the factory merges once you approve.`,
                  `Submit with \`t3_submit_output\`: your verdict, and for changes, what to change.`,
                ].join("\n"),
              },
              thread: reviewer,
              prompt: `The builder pushed changes to ${pr}. Bring your worktree to origin/${branch}, then review it again as the \`maestro-reviewer\` skill says, and submit your verdict.`,
              returns: Review,
              timeoutMinutes: budgets.reviewTimeoutMinutes,
              pr,
            });
            reviewer = review.thread;
            if (review.value.verdict === "changes") {
              problem = `The reviewer asked for changes on ${pr}:\n\n${review.value.changes}`;
            } else {
              // The reviewer may have pushed its own fixes, which no check has run on yet.
              const approved = yield* pullRequests.wait(
                `checks/${round}/approved`,
                { project: key.scope, url: pr },
                { until: "checks", timeout: minutes(budgets.checksTimeoutMinutes) },
              );
              if (Option.isSome(approved) && approved.value.state === "merged") break;
              if (
                Option.isNone(approved) ||
                approved.value.state === "closed" ||
                approved.value.checks === "failing"
              ) {
                problem = `The reviewer approved ${pr}, but its checks did not pass on the head the review left. Fix them on the same branch and push.`;
              } else {
                const base = yield* hiccupProof(
                  `base/${round}/now`,
                  Schema.String,
                  deps.baseHead(key.scope),
                );
                const check =
                  base === reviewedBase || settings.checkCommand.trim() === ""
                    ? { passed: true, output: "" }
                    : yield* hiccupProof(
                        `merged-check/${round}`,
                        CheckResult,
                        deps.checkMerged({
                          scope: key.scope,
                          branch,
                          command: settings.checkCommand,
                        }),
                      );
                if (!check.passed) {
                  problem = `${MAIN} moved since the review, and \`${settings.checkCommand}\` fails on ${pr} merged into it:\n\n${check.output}`;
                } else {
                  const merged = yield* step.try(
                    `merge/${round}`,
                    { returns: Schema.Void, retry: { times: budgets.infraRetries } },
                    pullRequests.act({ project: key.scope, url: pr }, "merge", {
                      mergeMethod: settings.mergeMethod,
                    }),
                  );
                  if (merged.outcome === "done") break;
                  problem = `Merging ${pr} failed: ${merged.reason}. Bring the branch up to date with ${MAIN} and push.`;
                }
              }
            }
          }
          if (++fixRounds > budgets.fixRounds) {
            yield* retryOrDrop(
              `${budgets.fixRounds} fix rounds did not get ${pr} merged. Last: ${problem}`,
              pr,
            );
            fixRounds = 1;
          }
          yield* move("building");
          built = yield* job(`fix/${round}`, {
            fresh: { ...builder, brief: `${builder.brief}\n\n## Where it stands\n\n${problem}` },
            thread: built.thread,
            prompt: `${problem}\n\nFix it on \`${branch}\`, push, and submit the pull request's URL again.`,
            returns: Built,
            timeoutMinutes: buildTimeout,
            pr,
          });
          pr = built.value.pullRequest;
        }
        yield* move("done");
        return pr;
      }),
  );
