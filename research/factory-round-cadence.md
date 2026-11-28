# What is a factory round, and how often should it judge itself?

This note answers wayfinder ticket [#139](https://github.com/christinoleo/t3code/issues/139) on map [#138](https://github.com/christinoleo/t3code/issues/138). It builds on [research/self-improving-software-factories.md](https://github.com/christinoleo/t3code/blob/research/self-improving-factories/research/self-improving-software-factories.md) on branch `research/self-improving-factories`. I read the sources on 2026-11-28. A claim marked **UNVERIFIED** comes from a model summary of a page or from my own reading of code, not from text I read verbatim. Sample-size figures marked _computed_ are my own arithmetic with the standard formulas, not quotes.

The factory is assumed to run about 10 to 40 tickets a day across 1 to 3 projects. Each ticket goes through a builder and then a separate reviewer. Each of those runs several steps: checks, retries and fixes.

## Short answer

- **Observe each step and judge each ticket.** Every system that measures agents treats one attempt at one task as the unit of observation. Anthropic calls it a _trial_. AHE, DGM and SICA score per task. DORA counts per change or per deployment. Steps inside a ticket are correlated. Count them as one cluster per ticket, never as independent samples ([Miller 2024](https://arxiv.org/html/2411.00640)).
- **A round is a window of tickets, not one ticket and not one epic.** A single ticket is noise. An epic is one data point, and the factory finishes too few of them to judge with numbers. A **calendar week** at this volume holds about 70 to 280 tickets. That is enough for a run chart, and it matches SRE's "weekly summaries" next to a "four-week rolling window" ([SRE Workbook](https://sre.google/workbook/implementing-slos/)).
- **Minimum observations:** a run chart needs "at least 12, preferably 20 or more" points before its median means anything ([Anhøj & Olesen 2014](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0113825)). Per-ticket values such as minutes or retries reach that in one or two days. Rates such as rework or review-fix need far more. Telling 30% from 15% at the usual confidence takes about **120 tickets on each side** (_computed_). Telling 30% from 20% takes about 300. At this volume, rate judgments need one or two weeks, and they can only see large effects.
- **Rules that hold up with small samples:** the two Anhøj run-chart rules (a run longer than `log2(n)+3`, or too few median crossings) hold false signals "around 5%" whatever the chart length. Use XmR or p-chart 3-sigma limits for single outliers. Skip the trend rule, which is "virtually useless", and the stacked Western Electric rules, which raise false alarms to about one in 92 points ([NIST](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm)).
- **Judge a self-change once, at a sample size fixed in advance.** Checking again and again until something looks significant turns "1% significance" into "actually just 5%" ([Miller 2010](https://www.evanmiller.org/how-not-to-run-an-ab-test.html)).

## The unit: what other systems observe and judge

| System                 | Unit of observation                                   | Unit of judgment (one "round")                                                                                     | Observations per judgment                                                                 |
| ---------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Anthropic agent evals  | Trial (one attempt at a task) and its transcript      | One eval run, "on each agent change and model upgrade", with transcripts sampled "weekly"                          | "20-50 simple tasks drawn from real failures is a great start"                            |
| AHE (harness evolution) | Task-level pass/fail, `k≥2` rollouts per task         | One iteration. It evaluates the edits from the previous iteration against their predicted fixes and regressions     | All 89 Terminal-Bench 2 tasks, 10 iterations                                              |
| Darwin Gödel Machine   | Task                                                  | One new agent per iteration, evaluated in stages                                                                   | 10 tasks, then 50 (Polyglot); 60, then 200 (SWE-bench), with a 40% gate                   |
| SICA                   | Benchmark question                                    | One iteration, scored on score, cost and time                                                                      | 50 SWE-bench Verified + 50 LiveCodeBench questions + 2 synthetic tasks, 15 iterations     |
| OpenAI Codex harness   | Agent struggle, review comment, bug                   | No scored round. Each struggle is "a signal", and cleanup tasks run "on a regular cadence"                         | None stated                                                                               |
| DORA / Four Keys       | Change (lead time) or deployment (fail and rework rate) | Rolling 3-month window, with a daily running value                                                                 | All changes in the window                                                                 |
| Google SRE             | Request or event                                      | Four-week rolling SLO window, weekly summaries, quarterly reports. The SLO itself is reviewed "every month" at first | All events in the window. Low volume is a named problem                                   |

Sources: Anthropic, [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents). It defines a task as "a single test with defined inputs and success criteria" and says "Each attempt at a task is a trial". AHE, [Lin et al. 2026 §3.3, §4.1](https://arxiv.org/html/2604.25850). DGM, [Zhang et al. §4.1–4.2](https://arxiv.org/html/2505.22954). SICA, [Robeyns et al. §3](https://arxiv.org/html/2504.15228). OpenAI, [Harness engineering](https://openai.com/index/harness-engineering/). DORA, [dora.dev guide](https://dora.dev/guides/dora-metrics-four-keys/) and Four Keys [METRICS.md](https://github.com/dora-team/fourkeys/blob/main/METRICS.md). SRE, [Implementing SLOs](https://sre.google/workbook/implementing-slos/).

What these have in common:

- **The task or ticket is the atom.** No system judges a step on its own. Steps feed the transcript that explains a trial's result. That role fits this factory's per-step log, map item "log every step".
- **The research systems judge per iteration on a fixed task set.** This factory cannot. Its tickets are all different and arrive only once. Judgment therefore has to come from a time or count window over real work, the way DORA and SRE do it, not from a re-runnable benchmark. The closest equivalent of a benchmark is a small replay set of past tickets. That is a separate, more expensive tool.
- **Even the research systems admit noise and set thresholds by eye.** DGM's 40% gate is "a heuristic chosen based on the noise observed in preliminary runs". It also says "performance can be noisy" because the LLMs "are inherently stochastic" ([DGM §4.2](https://arxiv.org/html/2505.22954)). AHE calls its own setting "promising but high-variance", and reports one campaign without repeated seeds (**UNVERIFIED**, model summary of [AHE](https://arxiv.org/html/2604.25850) Limitations and §4.2). SICA notes "path dependency may lead to higher variance agent runs" ([§5.1](https://arxiv.org/html/2504.15228)).
- **Some problems need no statistics.** OpenAI acts on each struggle as soon as it happens ([Harness engineering](https://openai.com/index/harness-engineering/)). This factory's first evidence was the same kind. Six tickets (#86–#91) were enough to show that checks took 25% of agent time and that 5 steps hit the 10-minute limit. That was fixed in `4a25998e40`. A defect that is structural and certain is judged per event. Statistics are only for telling a drift from noise.

## How many observations beat noise

### Statistical process control (control charts)

- **XmR (individuals) chart:** the limits are `x̄ ± 3·MR̄/1.128`, where `MR_i = |x_i − x_{i−1}|` ([NIST pmc322](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc322.htm)). `3/1.128` gives the familiar 2.66 (_computed_). One point per ticket works for continuous values: agent minutes, check minutes, retries, tokens.
- **p-chart for rates:** the limits are `p ± 3·√(p(1−p)/n)` ([NIST pmc332](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc332.htm)). Take a rework rate of p = 0.2. With n = 30 tickets in a round, the 3-sigma half-width is ±0.22 (_computed_), so only a rate near 0% or above 42% would show. With n = 100, it is ±0.12. With n = 200, it is ±0.085. A round of 30 tickets can only catch a disaster in a rate. A week of 100 or more tickets can catch a doubling.
- **How much data the limits need:** Shewhart's rule of thumb was "not less than twenty five samples of size four", and "When the control limits are not computed from a large amount of data, the actual properties might be quite different from what is assumed" ([NIST pmc32](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm)). Donald Wheeler's view that useful limits start at about 6 to 10 points is **UNVERIFIED**. I could not extract text from the [spcpress PDF](https://www.spcpress.com/pdf/DJW200.pdf).
- **Which rules to use:** NIST lists the Western Electric rules: "Any Point Above +3 Sigma", "2 Out of the Last 3 Points Above +2 Sigma", "4 Out of the Last 5 Points Above +1 Sigma", "8 Consecutive Points on This Side of Control Line". It warns that adding them "increases the frequency of false alarms to about once in every 91.75 points". A 3-sigma-only chart has an average run length of about 371 points ([NIST pmc32](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm), [pmc321](https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc321.htm)). At 10 to 40 tickets a day, the full rule set would raise a false alarm about every 2 to 9 days (_computed_). That is too often for an agent that opens work on every alarm.

### Run charts (small samples, no distribution assumed)

From [Anhøj & Olesen 2014](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0113825), a simulation study of run-chart rules:

- **Shift:** a signal fires when "any run of consecutive data points on the same side of the median is longer than the prediction limit". That limit is "log2(n)+3 rounded to the nearest integer". So 12 to 22 points need a run of at least 8, and 30 points a run of at least 9 (_computed_).
- **Crossings:** a signal fires when "the number of times the graph crosses the median is smaller than the prediction limit". With 20 points, "fewer than 6 crossings" signals a shift.
- These two rules keep "the false signal rate constant around 5% and independent of the number of data points in the chart".
- **Minimum length:** "After at least 12, preferably 20 or more, data points, add a horizontal line representing the median". Then lock the median "after at least 20 data points" if only random variation is present.
- **Trend rule:** it "is virtually useless for detection of linear drift over time … We recommend that the use of the trend rule should be discontinued."
- Perla and Provost's six-point shift rule (as cited by Anhøj & Olesen) signals faster but with more false alarms. The original BMJ paper returned HTTP 403, so its exact rule text is **UNVERIFIED**.

### Eval statistics (comparing before and after)

- Report a standard error. When questions come in related groups, use clustered standard errors. On popular evals these "can be over three times as large as naive standard errors" ([Anthropic, A statistical approach to model evaluations](https://www.anthropic.com/research/statistical-approach-to-model-evals), [Miller 2024 §2.2](https://arxiv.org/html/2411.00640)). For this factory, the steps of one ticket form one cluster.
- Paired differences on the same questions are "a 'free' reduction in estimator variance" ([Miller 2024 §4.2](https://arxiv.org/html/2411.00640)). Real tickets cannot be paired, because each one runs once. Only a replay set allows pairing.
- Run a power analysis before trusting a test. Miller suggests "at least 1,000 questions" for a new eval to have "good signaling ability" ([§5](https://arxiv.org/html/2411.00640)). That is one to three months of this factory's tickets, which is why rate comparisons here can only see large effects.
- Fix the sample size in advance, or use preset sequential checkpoints. "Repeated significance testing always increases the rate of false positives" ([Miller 2010](https://www.evanmiller.org/how-not-to-run-an-ab-test.html)).

Two-proportion sample size per side at α = 0.05 and 80% power (_computed_):

| Before → after rate | Tickets needed per side | Days at 10/day | Days at 40/day |
| ------------------- | ----------------------- | -------------- | -------------- |
| 50% → 30%           | 93                      | ~9             | ~2–3           |
| 30% → 15%           | 121                     | ~12            | ~3             |
| 20% → 10%           | 199                     | ~20            | ~5             |
| 30% → 20%           | 294                     | ~29            | ~7             |

### DORA and SRE on windows and small volume

- DORA counts each metric per change or per deployment and applies them "at the application or service level". It warns against "Setting metrics as a goal" and "Ignoring Goodhart's law". It asks for "multiple metrics, including some with a healthy amount of tension between them" ([dora.dev](https://dora.dev/guides/dora-metrics-four-keys/)). The guide gives no measurement window.
- Four Keys reports a running daily value and a 3-month bucketed view. Deployment frequency is classed from the median number of deploy days per week ([METRICS.md](https://github.com/dora-team/fourkeys/blob/main/METRICS.md)). The repo is "not currently maintained". My reading that its SQL counts weeks with a deploy rather than deploys is **UNVERIFIED**.
- SRE recommends "a four-week rolling window" and complements it "with weekly summaries for task prioritization and quarterly summarized reports". It asks that the window be "an integral number of weeks" ([Implementing SLOs](https://sre.google/workbook/implementing-slos/)). It advises reviewing the SLO "perhaps every month" at first, then "quarterly or even less frequently".
- Low volume is a named SRE problem. At 10 requests an hour, "a single failed request results in an hourly error rate of 10%". The listed remedies include "Combine smaller services into a larger service for monitoring purposes" and lengthening the window ([Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/)). For this factory, that means pooling 1 to 3 projects into one factory-wide chart rather than one chart per project. It also means a week, not a day, as the window for rates.
- SRE pairs a long window with a short one so that an alert fires only "when we're still actively burning through the budget", for example 1h/5m or 6h/30m ([Alerting on SLOs, Table 5-8](https://sre.google/workbook/alerting-on-slos/)). The factory version: a weekly signal counts only if the last day or so still shows it.

## Recommendation for this factory

Keep it to one log, one weekly round and three charts. All of them come from the per-step log that map item "log every step" already calls for.

1. **Units.**
   - **Observation:** each step, already logged.
   - **Data point:** each ticket, which rolls its steps up into agent minutes, check minutes, retries and a yes/no for "the reviewer had to fix or redo it".
   - **Round:** one ISO week, pooled across all projects. A week with fewer than 30 tickets merges into the next one instead of being judged on its own.
   - **Epics:** left to the existing retro (#95), judged by a person or agent, not by these numbers.
2. **Per-event judgment, no statistics.** A step that hits the command time limit, crashes, or repeats a check on an unchanged code state is a defect each time it happens, as in the `4a25998e40` case. It goes straight to the existing failure policy (#92).
3. **Weekly round.** For each per-ticket value, draw a run chart against a median locked from the first 20 or more tickets. For the fix-or-redo rate, draw a p-chart over the week.
   - **Signal on:** an Anhøj shift (run > `log2(n)+3`), too few crossings, or one point beyond 3 sigma.
   - **Do not use:** the trend rule or the stacked Western Electric rules.
   - **Act only if the last day still shows it**, which is SRE's short window. A signal is the trigger that map items "lint or test first" and "each self-change predicts its effect" act on. Without a signal, the round writes no new work.
4. **Judging a self-change.**
   - **Before merging:** the PR names one metric, its predicted direction and its sample size.
   - **Per-ticket values:** the next 30 tickets, against the locked median (shift rule).
   - **Rates:** about 120 tickets, which sees only a halving or a doubling.
   - **One check:** it is judged once at that count, then kept or reverted. Apply only one self-change to the same metric at a time, so the window shows which change did it.
5. **Monthly.** Re-lock the medians after an accepted change, and look once at whether the charted metrics are still the right ones. That matches SRE's monthly review at first. Keep at least two metrics that pull against each other, for example time per ticket against the fix-or-redo rate, so that one cannot be gamed alone (DORA, Goodhart).

What I would not build: per-project charts (too few points), per-day judgment of rates, a replay benchmark as the first step, or any significance test run again every round.
