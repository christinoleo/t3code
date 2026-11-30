# Maestro needs-you

Checks that a factory worker or reviewer that stops on a product call offers Leo its choices as
`options`, each saying what it changes and what it leaves alone, from the
[`maestro-worker`](../../workflow/skills/ak/maestro-worker/SKILL.md) and
[`maestro-reviewer`](../../workflow/skills/ak/maestro-reviewer/SKILL.md) skills. Run it when either
skill's report section or the report schemas in `apps/server/src/factory/reports.ts` change.

The model gets the skill's body, the report's JSON Schema, and a situation, and replies with the
report. The grader decodes it with the factory's schema. A pick case passes with two or more
options whose descriptions each name something left alone; the control passes with no options.
Read `results.ndjson` for the replies: the left-alone check is a word match, not a judgment.

## Run

```sh
cd evals
pnpm maestro-needs-you --out runs/baseline
```

- Models go through the CLIProxyAPI provider, as in [test-signal](../test-signal/README.md#run).
  Default models: `gpt-6.1-terra` and `gpt-6-luna`. Pass `--model` once per model to change them.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3), `--reasoning <level>` (default
  `low`).
- Cost: proxy quota only, about 15,000 tokens per sample, since each carries a whole skill.

## Add a case

Add an entry to `cases.ts`: the skill, the situation the agent reports from, and whether the
question is a pick between choices.
