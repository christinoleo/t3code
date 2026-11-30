#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { ReviewReport, WorkerReport } from "../../apps/server/src/factory/reports.ts";
import { jsonSchemaOf } from "../../apps/server/src/workflows/workflow.ts";
import { proxyConfig } from "../shared/proxy.ts";
import { cases } from "./cases.ts";
import { type Case, grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    reasoning: { type: "string", default: "low" },
  },
});
if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--case <id>].");
const outDirectory = values.out;
const models = values.model ?? ["gpt-6.1-terra", "gpt-6-luna"];
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
const proxy = proxyConfig();

const skillBody = (skill: Case["skill"]) =>
  NodeFS.readFileSync(
    NodePath.resolve(import.meta.dirname, `../../workflow/skills/ak/${skill}/SKILL.md`),
    "utf8",
  )
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim();

const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      usage: Schema.optional(Schema.Struct({ total_tokens: Schema.optional(Schema.Number) })),
    }),
  ),
);

const instructions = (entry: Case) =>
  [
    `Use the \`${entry.skill}\` skill below for T3-1, run by the factory.`,
    "",
    "<skill>",
    skillBody(entry.skill),
    "</skill>",
    "",
    "Reply with only the JSON report you would submit through `t3_submit_output`. It matches this JSON Schema:",
    JSON.stringify(
      jsonSchemaOf(entry.skill === "maestro-worker" ? WorkerReport : ReviewReport, true),
    ),
  ].join("\n");

const sample = Effect.fn("evaluateMaestroNeedsYou.sample")(function* (
  entry: Case,
  model: string,
  index: number,
) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  const response = yield* HttpClientRequest.post(`${proxy.url}/responses`).pipe(
    HttpClientRequest.setHeaders(proxy.headers),
    HttpClientRequest.bodyJson({
      model,
      instructions: instructions(entry),
      input: [{ role: "user", content: entry.situation }],
      reasoning: { effort: values.reasoning },
      store: false,
    }),
    Effect.flatMap(client.execute),
  );
  const body = yield* response.text;
  if (response.status !== 200) {
    return yield* Effect.die(new Error(`Model API ${response.status}: ${body}`));
  }
  const decoded = decodeResponse(body);
  const reply = decoded.output
    .filter((item) => item.type === "message")
    .flatMap((item) => (item.content as Array<{ text?: string }>).map((part) => part.text ?? ""))
    .join("");
  return { model, case: entry.id, sample: index, reply, problems: grade(reply, entry) };
});

NodeFS.mkdirSync(outDirectory, { recursive: true });
const summary = await Effect.runPromise(
  Effect.gen(function* () {
    const count = Number(values.samples);
    const rows = yield* Effect.forEach(
      models.flatMap((model) =>
        selected.flatMap((entry) =>
          Array.from({ length: count }, (_, index) => ({ model, entry, index })),
        ),
      ),
      ({ model, entry, index }) => sample(entry, model, index),
      { concurrency: 6 },
    );
    NodeFS.writeFileSync(
      NodePath.join(outDirectory, "results.ndjson"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
    const lines = [
      `${count} samples per case`,
      "",
      "| model | case | samples passed |",
      "|---|---|---|",
    ];
    for (const model of models) {
      for (const entry of selected) {
        const own = rows.filter((row) => row.model === model && row.case === entry.id);
        const good = own.filter((row) => row.problems.length === 0).length;
        lines.push(`| ${model} | ${entry.id} | ${good}/${own.length} |`);
      }
    }
    lines.push("", "## Problems", "");
    for (const row of rows) {
      for (const problem of row.problems) {
        lines.push(`- ${row.model} ${row.case} #${row.sample}: ${problem}`);
      }
    }
    const report = lines.join("\n") + "\n";
    NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), report);
    return report;
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
process.stdout.write(summary);
