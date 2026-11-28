# How does a factory prove a self-change helped?

Research for wayfinder ticket [#142](https://github.com/christinoleo/t3code/issues/142) on map [#138](https://github.com/christinoleo/t3code/issues/138). Read on 2026-11-28. It builds on [research/self-improving-software-factories.md](https://github.com/christinoleo/t3code/blob/research/self-improving-factories/research/self-improving-software-factories.md) (the "baseline"), and goes deeper on how to check one self-change. Claims come from papers, vendor docs and the factory's own source. **UNVERIFIED** marks anything I did not read in the primary text. Sample sizes marked *computed* are my arithmetic with the cited formula, under the assumptions stated next to them.

## Short answer

- **At this factory's volume, no statistical method can tell a small effect from noise.** Detecting a 20-point change in a 50% rate needs about 100 tickets per arm ([Kohavi et al. 2009](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf), *computed*). The factory merges about 15 PRs a day while an epic runs, and lands a self-change every 4 to 5 tickets (see [Volume](#this-factorys-volume)). Each self-change sees fewer tickets than any test needs before the next one lands.
- **So prove only what is big and mechanical, and serialize self-changes.** A change that removes a step outright (checks per PR from 3 to 1) shows up in a handful of tickets. A change whose claimed effect is "reviews get a bit better" cannot be shown at this volume by any method this ticket compares. It should be judged by Leo reading it, not by a number.
- **Predict-then-check is the right core, but predictions do not catch regressions.** In AHE, the one system that checks a prediction for each edit, fix predictions beat chance about 5×. Regression predictions were barely above random: 11.8% precision against a 5.6% baseline ([AHE §4.4.2](https://arxiv.org/abs/2604.25850)). Regressions need a fixed guardrail that is watched whatever the change predicted.
- **Replay and A/B cost too much for what they buy here.** A paired replay big enough to see a 10-point change needs about 87 tickets, each built and reviewed twice ([Miller 2024](https://arxiv.org/abs/2411.00640), *computed*), so about 350 to 500 agent runs. An A/B split adds no runs, but needs about 200 tickets per test with every other self-change frozen.
- **Rollback should be the factory's normal revert task, triggered by a guardrail, not a silent auto-revert.** That matches auto-abort in experiment platforms ([Kohavi §6.2.2](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)) and abort-on-failed-analysis in [Argo Rollouts](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/). The revert goes through the same build-and-review loop the map asks for.

## This factory's volume

Measured from `gh pr list --state merged` and `git log origin/main` on 2026-11-28:

- About 45 fork PRs merged from 2026-11-26 to 2026-11-28, all in epics (folders, then the built-in factory #85). Before that, the fork merged about 12 PRs in the first half of November. Volume is **bursty**: roughly 10 to 20 tickets on an epic day, near zero between epics.
- About 10 maestro self-changes landed on main on 2026-11-27 and 2026-11-28 (`fix(workflow)`/`feat(workflow)`: #28, #29, #55, #61, #77, #99, #118, the mistake-log change, the reviewer-settle change, `4a25998e40`). That is **one self-change per 4 to 5 tickets**.
- The built-in factory (branch `epic/85`) already logs every step. `factory_task_entries` is an append-only timeline. Each `attempt` entry records `phase` (build, fix, review, final-review, research, session, triage), `outcome` (succeeded, failed, needs-you), `failure` (infra or agent), the thread, and a timestamp (`apps/server/src/factory/FactoryTasks.ts`, `factorySchema.ts` on `origin/epic/85`). What it **does not** record is which version of the harness (skills, factory code) ran the attempt.

One ticket is about 2 to 3 agent runs: build, review, and sometimes a fix. That is my reading of the attempt phases, not a measured average.

## Why this is hard: noise in agent runs

- **The same agent on the same tasks varies run to run.** On SWE-bench Verified (500 tasks, 10 runs each, 60,000 trajectories), single-run pass@1 varied by 2.2 to 6.0 points across runs, with a standard deviation of 0.7 to 1.8 points. Temperature 0 did not reduce it: the variance "never decreases and sometimes increases with temperature zero" ([On Randomness in Agentic Evals §2.4.1](https://arxiv.org/abs/2602.07150)). Runs diverge "in the 1% of the total trajectory" (§2.4.3). The authors warn that "a 3 percentage point increase on a single run could be purely due to randomness" (§2.4.1).
- **One task is not reliable either.** τ-bench defines pass^k, the chance that all k trials of a task succeed. gpt-4o goes from about 61% at pass^1 to about 25% at pass^8 in retail ([Yao et al. 2024 §3, abstract](https://arxiv.org/abs/2406.12045)). Whether one ticket succeeds is close to a coin flip weighted by its difficulty.
- **Even AHE's headline gain on SWE-bench is inside that noise.** AHE reports 75.6% against a 75.2% seed on SWE-bench Verified ([AHE Table 2](https://arxiv.org/abs/2604.25850)). The 0.4-point gap is below the 0.7 to 1.8 point run-to-run spread above. AHE reports no repeated campaigns or confidence intervals, and calls its setting "high-variance" (Limitations).
- **A fix chosen after a bad stretch looks good anyway.** Self-changes are triggered by bad rounds, and the next rounds drift back toward the average whether or not the change did anything (regression to the mean). This is standard statistics, and I did not find a source specific to agents to cite. Google SRE makes the same point for releases: "it is difficult to assess degradation of performance with before/after evaluation", because the change "may very well have happened in the control system too" ([SRE Workbook, Canarying Releases](https://sre.google/workbook/canarying-releases/)).

## The five methods

### 1. Predict-then-check on the next rounds

**How it works in the source.** AHE pairs "every edit with a self-declared prediction, later verified against the next round's task-level outcomes" ([abstract](https://arxiv.org/abs/2604.25850)). Each edit gets a manifest entry naming "the failure evidence, the inferred root cause, the targeted fix, and a predicted impact": "expected fixes and at-risk regressions" (§3.3). The next round "intersects the predicted-fix and predicted-regression sets with the observed task-level deltas to produce a per-edit verdict" (§3.3). Rejected edits are reverted "at file granularity", one git commit per edit (§1, §3.1). The check runs *before* the next round's analysis, so the verdict "binds each prior manifest entry as a contract rather than a rationale" (§3.3).

**What the source shows about it.** It measured prediction quality and did not ablate it ([§4.4.2](https://arxiv.org/abs/2604.25850)):

| Prediction | Precision | Recall | Random baseline (P / R) |
| ---------- | --------- | ------ | ----------------------- |
| Tasks the edit will fix | 33.7% | 51.4% | 6.5% / 10.6% |
| Tasks the edit will break | 11.8% | 11.1% | 5.6% / 5.4% |

"The agent can justify why an edit should help, but it cannot reliably name the tasks the same edit is about to break" (§4.4.2). Attribution is also confounded. Components "interact non-additively": three single-component gains sum to +11.1 points against +7.3 points for all of them together (§4.4.1).

**Cost in agent runs.** None beyond the tickets that run anyway, if the factory computes the check from its log. AHE reruns its whole benchmark each round: 89 tasks × k≥2 rollouts, about 32 hours for the campaign (§3.3, §4.1–4.2).

**Sample size at this volume.** It depends on the effect, not on the method. A mechanical effect such as "check runs per PR go from about 3 to 1" (`4a25998e40`) is many standard deviations wide, so 5 to 10 tickets show it. A rate effect such as "review failures go from 50% to 30%" needs the ~100 tickets per arm in the A/B section, which the factory never has between self-changes.

**How it fails.** The prediction is vague, so nothing can falsify it. Regressions go unpredicted (the table above). Two self-changes land in one window and the verdict blames the wrong one. Regression to the mean makes every change look good. The predicting agent chooses a metric it knows will move.

### 2. Before/after with control charts

**How it works.** An individuals (XmR) chart puts each observation on a line with limits at x̄ ± 3·MR̄/1.128, where MR̄ is the mean moving range ([NIST 6.3.2.2](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc322.htm)). A rate, such as failures per batch, goes on a p-chart with limits p̄ ± 3·√(p̄(1−p̄)/n) ([NIST 6.3.3.2](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc332.htm)). The Western Electric rules flag a point beyond 3σ, 2 of 3 beyond 2σ, 4 of 5 beyond 1σ, or 8 in a row on one side ([NIST 6.3.2](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm)).

**Cost in agent runs.** None. It reads the attempt log.

**Sample size.**

- Setting limits needs a stable baseline. Shewhart's rule of thumb is "not less than twenty five samples", and recalculating needs "at least 30 more data points" ([NIST 6.3.2](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm)). At this volume, about 25 attempts of one phase is one to two epic days.
- Detecting a shift is slow when the shift is small. For a Shewhart chart, the average run length (ARL) to detect a 1σ shift is about 44 points. A CUSUM chart detects it in about 8.4. "The Shewhart chart is superior for detecting large shifts and the CUSUM scheme is faster for small shifts" ([NIST 6.3.2.1](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc321.htm), [6.3.2.3.1](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc3231.htm)). The 8-in-a-row rule needs 8 points after the change by definition.
- False alarms add up. With the 3σ rule alone, a stable process raises a false alarm about every 370 points. With all the Western Electric rules, it is "about once in every 91.75 points" ([NIST 6.3.2](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm)). Three metrics at ~50 attempts a week would give a false alarm roughly every two weeks (*computed*).

**How it fails.** Before/after has no concurrent control, so anything else that changed at the same time gets the credit: the ticket mix, the model, an upstream merge, another self-change ([SRE Workbook](https://sre.google/workbook/canarying-releases/)). Bursty epics make the "process" itself change between epics (UI work against server work). It is still the cheapest way to see a large shift or a regression, and that is the job it should get.

### 3. A/B: route a share of tickets to each version

**How it works.** Randomly assign each ticket to the old or new harness, run both at the same time, and compare. Kohavi recommends 50/50 for power ([§6.2.4](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)), A/A tests to check the system ([§3.1, §6.2.1](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)), and ramping up with auto-abort ([§3.5.1, §6.2.2](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)). SRE calls canarying "effectively an A/B testing process" against a concurrent control, and advises "running only one canary deployment at a time" ([SRE Workbook](https://sre.google/workbook/canarying-releases/)).

**Cost in agent runs.** No extra runs. Each ticket runs once, on one version. Two versions of skills and code must be deployable side by side, which is extra machinery.

**Sample size.** n = 16σ²/Δ² per variant, for 95% confidence and 80% power ([Kohavi §3.2, eq. 2](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)). *Computed* for this factory:

| Metric and effect | Per arm | Total tickets |
| ----------------- | ------- | ------------- |
| Rate near 50% (e.g. review sends it back), −30 points | 44 | ~90 |
| Same, −20 points | 100 | ~200 |
| Same, −10 points | 400 | ~800 |
| Rare event near 10% (e.g. needs-you), halved to 5% | 576 | ~1,150 |
| Time per step, coefficient of variation ≈ 1 (assumed), −30% | 178 | ~360 |

At about 50 to 100 tickets in an active week, even the 30-point case takes one to two active weeks with every other self-change frozen.

**How it fails.** Underpowered: Kohavi calls running "underpowered" experiments "a common mistake" ([§6.2.3](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)). Tickets in one epic share a branch, so the arms interfere. Freezing other self-changes for weeks blocks the factory's own improvement. If the change is to the reviewer, the treatment also changes the measurement.

### 4. Replay a set of past tickets

**How it works.** Rerun a fixed set of past tickets on the old and new harness, and compare per ticket. Anthropic recommends starting from "20-50 simple tasks drawn from real failures", graduating evals that pass reliably to a regression suite, and reading transcripts to check graders ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents), via the baseline). Pairing by question removes ticket difficulty from the variance. Correlations of 0.3 to 0.7 between models are typical, and pairing is a "free" variance reduction ([Miller, Anthropic 2024](https://www.anthropic.com/research/statistical-approach-to-model-evals); [arXiv 2411.00640 §4.2](https://arxiv.org/abs/2411.00640)).

**Sample size.** n = (z_α/2 + z_β)² · (ω² + σ²_A/K_A + σ²_B/K_B) / δ² ([Miller §5, eq. 9](https://arxiv.org/abs/2411.00640)). With the paper's example ω² = 1/9 and one run per ticket (*computed*): δ = 20 points needs about 22 tickets, and δ = 10 points needs about 87. The paper's own example needs about 969 questions for 3 points. Its takeaway is that evals "should contain at least 1,000 questions" ([§5](https://arxiv.org/abs/2411.00640)). Running each ticket K times cuts the within-ticket part, but multiplies the cost by K. Raising K from 1 to 10 took a 198-question eval's minimum detectable effect from 13.2% to 7.5% (§5). For agents on SWE-bench, a 2-point gain at σ = 1.5 points needs 9 full runs per agent at p < 0.05 ([Randomness in Agentic Evals Table 2](https://arxiv.org/abs/2602.07150)).

**Cost in agent runs.** Each replayed ticket is a full build and review (2 to 3 runs) per version. A 22-ticket set compared on two versions is about 90 to 130 runs per self-change. An 87-ticket set is about 350 to 500. At one self-change per 4 to 5 tickets, replay would cost several times the factory's real work.

**How it fails.**

- **Grading.** A past ticket has no hidden test, only "was it merged". The judge is another agent, and grader bugs mislead badly: CORE-Bench went from 42% to 95% after grading fixes ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).
- **Leaks.** The answer is public: the closed issue links its merged PR, and an agent with `gh` can read it. The replay must cut that off. This is my inference; I found no source that measures it for this setup.
- **Drift.** Replays need the old base commit and old dependencies. The suite also goes stale as the product moves.
- **Saturation.** Once a set passes reliably it gives "no signal for improvement" ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).

### 5. Human review

**How it works in the sources.** Devin's knowledge suggestions wait for a human to approve, edit or dismiss them ([Devin docs](https://docs.devin.ai/product-guides/knowledge), via the baseline). Anthropic combines evals with "periodic human review", and notes "people testing agents find edge cases that evals miss" ([Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system), via the baseline). SRE's canary guidance ends at "pause and roll back the deployment, or perhaps contact a human" ([SRE Workbook](https://sre.google/workbook/canarying-releases/)).

**Cost in agent runs.** None. It costs Leo's attention, which is the scarcest resource the factory has.

**Sample size.** Not a statistical method. One careful read of one transcript can find a broken step that no metric would show for weeks.

**How it fails.** It does not scale. It anchors on the story in the PR body. It misses slow drifts that only a log shows.

## Comparison

| Method | Extra agent runs per self-change | Tickets needed at this volume | Main failure |
| ------ | -------------------------------- | ----------------------------- | ------------ |
| Predict-then-check (from log) | 0 | 5–10 for a mechanical effect; ~100+ per arm for a 20-point rate change | Misses regressions; overlapping changes confound it |
| Control chart, before/after | 0 | ~25 to set limits; ≥8 after the change; ~44 for a 1σ shift | No concurrent control; false alarms every ~90 points with all rules |
| A/B routing | 0 (plus running two versions) | ~90 for −30 points, ~200 for −20 points | Weeks of frozen self-changes; arms share a branch |
| Paired replay | ~90–130 (22 tickets) to ~350–500 (87 tickets) | 22 for δ=20 points, 87 for δ=10 | Grader errors, answer leaks, stale suite |
| Human review | 0 (Leo's time) | n/a | Doesn't scale; misses drift |

## Automatic rollback

- **What the sources do.** Experiment platforms auto-abort a treatment "significantly underperforming relative to the Control" by cutting its traffic to zero ([Kohavi §6.2.2](https://ai.stanford.edu/~ronnyk/2009controlledExperimentsOnTheWebSurvey.pdf)). Argo Rollouts aborts when an analysis fails more than `failureLimit` times. The default is 0: "no failures are tolerated" ([Argo docs](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/)). An "Inconclusive" run pauses the rollout and does not abort it ([same](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/)). Spinnaker's Kayenta judge uses a Mann-Whitney U test, needs 98% confidence before flagging a metric, and fails the canary at once on a "critical" metric ([Spinnaker canary judge](https://spinnaker.io/docs/guides/user/canary/judge/)). AHE reverts a rejected edit's file from git ([§3.1](https://arxiv.org/abs/2604.25850)). DGM keeps an archive so that a bad modification does not block later progress (baseline, [DGM §4](https://arxiv.org/abs/2505.22954)).
- **What carries over.** Every one of them triggers on a **pre-declared** threshold, compares against a **control**, and has a **third state** (paused or inconclusive) that hands off to a person instead of acting. None of them reverts on a guess.
- **The risk here is false rollbacks.** At about 90 points per false alarm with all Western Electric rules, a factory watching several metrics would revert good changes regularly. Use few metrics and the strict rules only: beyond 3σ, or 8 in a row on the bad side.

## Recommendation for this factory

This is sized to about 15 tickets a day in bursts, one self-change per 4 to 5 tickets, and no budget for extra agent runs. All of it reads the `attempt` log the built-in factory already writes.

1. **Stamp every attempt with the harness version.** Add the fork's commit SHA, or the last self-change PR number, to each `attempt` entry. Then before and after split by version, not by date. Cost: one field, no agent runs. This is the prerequisite for everything below.
2. **One self-change on trial at a time.** Others queue behind it, or land together and are judged as one batch. This is SRE's "one canary at a time". Without it, nothing can be attributed at this volume.
3. **Each self-change declares a mechanical prediction, and the factory checks it.** The PR body names one metric the log can compute (attempts per ticket in a phase, failures of one `failure` kind, time per phase, check runs), its value over the last ~25 attempts, the predicted direction and rough size, and a window of 10 to 15 attempts of the affected phase. The check is code, not an agent: when the window fills, it posts held, missed or inconclusive on the self-change's task. A change whose effect cannot be stated this way, such as "better reviews", goes to Leo as a human-review item with one transcript attached. It is not scored.
4. **Fixed guardrails catch regressions, whatever the change predicted.** Use three individuals charts over the log: attempt failure rate, needs-you rate, and time per attempt, per phase, with limits from the last ~25 attempts. Fire only on a point beyond 3σ, or 8 attempts in a row on the bad side, within the trial window. AHE shows predictions can't be relied on to name regressions.
5. **Rollback is a revert task, not a silent revert.** When a guardrail fires, or a prediction is missed by a clear margin, the factory files a revert of that self-change's commit as an ordinary task. The builder makes it and the reviewer merges it, like any ticket. Inconclusive means keep the change and say so in the digest. Self-changes are already one PR each, so the revert is cheap and the history is the archive.
6. **Don't build A/B routing or a replay suite now.** A/B needs weeks of frozen self-changes. Replay costs several times the factory's real work. The one exception worth noting for later: when a self-change edits the **reviewer or the checks themselves**, the log's metrics stop being a fair measure, because the change moved the grader. Route those to Leo's review (the baseline already says the reviewer should distrust edits to tests, lints and CI). Revisit a small replay set (about 20 past tickets) only if volume grows several-fold or a budget appears.

What this cannot do: prove small improvements. At this volume nothing in this ticket can. The plan accepts that and spends its effort on what it can do cheaply: large effects, regressions, and attribution.
