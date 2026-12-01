import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { FactoryProjectSettings, ProviderInstanceId, type TaskState } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import {
  type AgentResult,
  WorkflowAgentError,
  WorkflowAgents,
} from "../workflows/WorkflowAgents.ts";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import { unavailable, WorkflowForge } from "../workflows/WorkflowForge.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { FACTORY_WORKFLOW, type FactoryDeps, makeFactoryRun, taskIssue } from "./factoryRun.ts";

type Started = Parameters<WorkflowAgents["Service"]["start"]>[0];
/** How the turn of a step ends, by its key past the run id, such as `build/0/0`. */
type Script = (
  step: string,
  input: Started,
) => Partial<AgentResult> | "unstartable" | "misconfigured";

const PR = "https://github.com/me/app/pull/7";
const CREATED_AT = "2026-11-30T10:00:00.000Z";
const SETTINGS = Schema.decodeSync(FactoryProjectSettings)({ enabled: true, checkCommand: "" });

const world = (script: Script, settings = SETTINGS) => {
  const task = {
    state: "ready" as TaskState,
    generation: 0,
    reason: undefined as string | undefined,
  };
  const starts: Array<{ readonly step: string; readonly input: Started }> = [];
  const results = new Map<string, Partial<AgentResult>>();
  const merges: Array<string> = [];
  const gone = new Set<string>();
  const pullRequest = { state: "open", checks: "success" };
  let threads = 0;
  const deps: FactoryDeps = {
    task: () =>
      Effect.succeed({
        ...task,
        title: "Make it faster",
        body: "## Why\nIt is slow.",
        url: "https://app.t3.codes/issues?scope=app&key=1",
        createdAt: CREATED_AT,
        filedBy: "thread-filer",
      }),
    move: (_key, to, _runId, reason) =>
      Effect.sync(() => {
        if (task.state === "dropped") return false;
        task.state = to;
        task.reason = reason;
        return true;
      }),
    settings: () => Effect.succeed(settings),
    baseHead: () => Effect.succeed("base-1"),
    checkMerged: () => Effect.succeed({ passed: true, output: "" }),
    threadGone: (thread) => Effect.succeed(gone.has(thread.threadId)),
  };
  const agents = WorkflowAgents.of({
    start: (input) =>
      Effect.gen(function* () {
        const step = input.key.slice(input.key.indexOf("/") + 1);
        starts.push({ step, input });
        const result = script(step, input);
        if (result === "unstartable") {
          return yield* new WorkflowAgentError({ reason: "no machine" });
        }
        if (result === "misconfigured") {
          return yield* new WorkflowAgentError({ reason: "no model", misconfigured: true });
        }
        results.set(input.key, result);
        return { threadId: input.thread ?? `thread-${++threads}`, turnId: input.key };
      }),
    result: (turn) =>
      Effect.succeed({ ending: "completed", detail: "", reply: "", ...results.get(turn.turnId) }),
    interrupt: () => Effect.succeed("ended"),
  });
  const forge = WorkflowForge.of({
    ...unavailable,
    pullRequests: {
      ...unavailable.pullRequests,
      read: () =>
        Effect.sync(
          () =>
            ({
              state: pullRequest.state,
              mergeability: "mergeable",
              url: PR,
              checks: [{ name: "ci", status: pullRequest.checks, description: null, url: null }],
            }) as never,
        ),
      act: (_pr, action, options) =>
        Effect.sync(() => {
          merges.push(`${action}:${options?.mergeMethod}`);
          pullRequest.state = "merged";
        }),
    },
  });
  return { deps, agents, forge, task, starts, merges, gone, pullRequest };
};

/** A factory engine on a fresh database. Time runs while `use` does: the engine polls on it. */
const run = Effect.fnUntraced(function* <A, E>(
  setup: ReturnType<typeof world>,
  use: (workflows: Workflows.Workflows["Service"]) => Effect.Effect<A, E>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-factory-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
    ),
    database,
  );
  const engine = WorkflowEngine.layer([makeFactoryRun(setup.deps)]).pipe(
    Layer.provide(Layer.succeed(WorkflowAgents, setup.agents)),
    Layer.provide(Layer.succeed(WorkflowForge, setup.forge)),
    Layer.provide(database),
    Layer.provide(NodeCrypto.layer),
  );
  return yield* Effect.raceFirst(
    Effect.scoped(Effect.provide(Effect.flatMap(Workflows.Workflows, use), engine)),
    Effect.forever(TestClock.adjust("1 second")),
  );
});

const startRun = (workflows: Workflows.Workflows["Service"]) =>
  workflows.start(
    FACTORY_WORKFLOW,
    { scope: "app", number: 1, generation: 0 },
    { idempotencyKey: "factory/app/1/0" },
  );
const ended = (workflows: Workflows.Workflows["Service"], runId: string) =>
  workflows.waitFor(runId, (run) => ["completed", "stopped", "paused"].includes(run.status));
const answer = Effect.fn("answer")(function* (
  workflows: Workflows.Workflows["Service"],
  runId: string,
  choice: string,
) {
  const asked = yield* Workflows.wholeLists(workflows.watch).pipe(
    Stream.map((lists) => lists.questions.find((question) => question.runId === runId)),
    Stream.filter((question) => question !== undefined),
    Stream.runHead,
  );
  const question = Option.getOrThrow(asked);
  yield* workflows.answer(runId, question.name, { choice });
  return question;
});

const built = { output: { pullRequest: PR } };
const approve = { output: { verdict: "approve", changes: "" } };

it.effect("builds, waits for checks, reviews, merges and marks the task Done", () =>
  Effect.gen(function* () {
    const setup = world((step) => (step.startsWith("build") ? built : approve));
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.deepStrictEqual([done.status, done.result], ["completed", PR]);
    assert.equal(setup.task.state, "done");
    assert.deepStrictEqual(setup.merges, ["merge:squash"]);
    const [build, review] = setup.starts;
    assert.deepStrictEqual(
      [build?.step, build?.input.launch?.workspace, build?.input.issue],
      [
        "build/0/0",
        { type: "worktree", baseRef: "main", startFromOrigin: true },
        { project: "app", url: "https://app.t3.codes/issues?scope=app&key=1" },
      ],
    );
    assert.include(build?.input.prompt, "`maestro-worker` skill");
    assert.include(
      build?.input.prompt,
      `git push origin HEAD:factory/T3-1-${Date.parse(CREATED_AT).toString(36)}`,
    );
    // The run is about the chat that filed the task, so its agents are that chat's tasks.
    assert.deepStrictEqual(
      [build?.input.parent, review?.input.parent],
      ["thread-filer", "thread-filer"],
    );
    assert.equal(review?.step, "review/0/0/0");
    assert.include(review?.input.prompt, "`maestro-reviewer` skill");
    assert.notEqual(review?.input.thread, "thread-1");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a review that asks for changes sends them to the builder's own thread", () =>
  Effect.gen(function* () {
    const setup = world((step) =>
      step === "fix/0/0/0"
        ? "unstartable"
        : step.startsWith("review/0/")
          ? { output: { verdict: "changes", changes: "Cache the lookup." } }
          : step.startsWith("review")
            ? approve
            : built,
    );
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.equal(done.status, "completed");
    const byStep = new Map(setup.starts.map((start) => [start.step, start.input]));
    // The first fix turn never started, so the same instructions go to the same thread again.
    assert.equal(byStep.get("fix/0/1/0")?.thread, "thread-1");
    assert.include(byStep.get("fix/0/1/0")?.prompt, "Cache the lookup.");
    assert.equal(byStep.get("review/1/0/0")?.thread, "thread-2");
    assert.equal(setup.starts.filter((start) => start.input.thread === undefined).length, 2);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a turn that died is tried again free, with no question", () =>
  Effect.gen(function* () {
    const setup = world((step) =>
      step.startsWith("build/0/")
        ? { ending: "failed", detail: "the provider crashed" }
        : step.startsWith("build")
          ? built
          : approve,
    );
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.equal(done.status, "completed");
    const retry = setup.starts.find((start) => start.step === "build/1/0")?.input;
    assert.equal(retry?.thread, "thread-2");
    assert.include(retry?.prompt, "Pick up where you left off");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("any other failure asks Retry or Drop; Retry continues the thread, Drop drops", () =>
  Effect.gen(function* () {
    const stopped = { ending: "stopped" as const, detail: "interrupted" };
    const retried = world((step) =>
      step === "build/0/0" ? stopped : step.startsWith("build") ? built : approve,
    );
    yield* run(retried, (workflows) =>
      Effect.gen(function* () {
        const { runId } = yield* startRun(workflows);
        const question = yield* answer(workflows, runId, "Retry");
        assert.equal(question.kind, "stuck");
        assert.equal((yield* ended(workflows, runId)).status, "completed");
      }),
    );
    const retry = retried.starts.find((start) => start.step === "build/1/0")?.input;
    assert.deepStrictEqual(retry?.thread, "thread-1");
    assert.include(retry?.prompt, "Leo asked to retry");

    const dropped = world((step) => (step === "build/0/0" ? stopped : built));
    yield* run(dropped, (workflows) =>
      Effect.gen(function* () {
        const { runId } = yield* startRun(workflows);
        yield* answer(workflows, runId, "Drop");
        assert.equal((yield* ended(workflows, runId)).status, "stopped");
      }),
    );
    assert.deepStrictEqual(
      [dropped.task.state, dropped.task.reason],
      ["dropped", "the agent's turn was stopped: interrupted"],
    );
    assert.deepStrictEqual(dropped.merges, []);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a thread that is gone hands off to a new worker through a handoff", () =>
  Effect.gen(function* () {
    const setup = world((step) =>
      step.startsWith("build/0/handoff")
        ? { output: { handoff: "Half the cache is in; the tests are not." } }
        : step.startsWith("build/0/")
          ? { ending: "failed", detail: "the machine went away" }
          : step.startsWith("build")
            ? built
            : approve,
    );
    setup.gone.add("thread-2");
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.equal(done.status, "completed");
    const handoff = setup.starts.find((start) => start.step.startsWith("build/0/handoff"))?.input;
    assert.include(handoff?.prompt, "`handoff` skill");
    const fresh = setup.starts.find((start) => start.step === "build/1/0")?.input;
    assert.isUndefined(fresh?.thread);
    assert.include(
      fresh?.prompt,
      "## Handoff from the previous agent\n\nHalf the cache is in; the tests are not.",
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a task split into smaller tasks ends Done as split, with no PR and no question", () =>
  Effect.gen(function* () {
    const setup = world(() => ({ output: { split: ["T3-2", "T3-3"] } }));
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.deepStrictEqual([done.status, done.result], ["completed", "split into T3-2, T3-3"]);
    assert.deepStrictEqual(
      [setup.task.state, setup.task.reason],
      ["done", "Split into T3-2, T3-3."],
    );
    assert.deepStrictEqual(
      [setup.starts.map((start) => start.step), setup.merges],
      [["build/0/0"], []],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("checks that fail on the head a review left go to the builder before any merge", () =>
  Effect.gen(function* () {
    const setup = world((step) => {
      if (step === "review/0/0/0") setup.pullRequest.checks = "failure";
      if (step.startsWith("fix/")) setup.pullRequest.checks = "success";
      return step.startsWith("review") ? approve : built;
    });
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.equal(done.status, "completed");
    const fix = setup.starts.find((start) => start.step === "fix/0/0/0")?.input;
    assert.equal(fix?.thread, "thread-1");
    assert.include(fix?.prompt, "its checks did not pass on the head the review left");
    assert.deepStrictEqual(setup.merges, ["merge:squash"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a split into no tasks is not accepted as a result", () =>
  Effect.gen(function* () {
    const setup = world((step) => ({
      output: { split: step === "build/0/0" ? [] : ["T3-2"] },
    }));
    const done = yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.deepStrictEqual([done.status, done.result], ["completed", "split into T3-2"]);
    assert.include(setup.starts[1]?.input.prompt, "does not fit");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a run stuck before its builder starts still shows on the task's issue", () =>
  Effect.gen(function* () {
    const setup = world(() => "unstartable");
    yield* run(setup, (workflows) =>
      Effect.gen(function* () {
        const { runId } = yield* startRun(workflows);
        const question = yield* answer(workflows, runId, "Retry");
        const about = yield* workflows.about({
          subject: "https://app.t3.codes/issues?scope=app&key=1",
          issue: taskIssue({ scope: "app", number: 1 }),
        });
        assert.deepStrictEqual(
          about.runs.map((found) => found.runId),
          [runId],
        );
        assert.equal(question.kind, "stuck");
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a review with no reviewer set starts on the builder's model", () =>
  Effect.gen(function* () {
    const builder = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };
    const setup = world((step) => (step.startsWith("build") ? built : approve), {
      ...SETTINGS,
      builder,
    });
    yield* run(setup, (workflows) =>
      Effect.flatMap(startRun(workflows), (started) => ended(workflows, started.runId)),
    );
    assert.deepStrictEqual(
      setup.starts.map((start) => [start.step, start.input.model]),
      [
        ["build/0/0", builder],
        ["review/0/0/0", builder],
      ],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a start refused for its configuration asks at once, with the cause", () =>
  Effect.gen(function* () {
    let refusals = 1;
    const setup = world((step) =>
      step.startsWith("build") ? (refusals-- > 0 ? "misconfigured" : built) : approve,
    );
    yield* run(setup, (workflows) =>
      Effect.gen(function* () {
        const { runId } = yield* startRun(workflows);
        const question = yield* answer(workflows, runId, "Retry");
        assert.include(question.request, {
          title: "T3-1 is stuck: the agent could not be started: no model",
        });
        assert.equal((yield* ended(workflows, runId)).status, "completed");
      }),
    );
    assert.deepStrictEqual(
      setup.starts.slice(0, 2).map((start) => start.step),
      ["build/0/0", "build/1/0"],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
