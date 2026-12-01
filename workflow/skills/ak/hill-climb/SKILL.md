---
name: hill-climb
description: Pin down what success means before building - the observable outcome, how to check it, the hard constraints, and when to stop. Use before implementing or briefing work whose done state is unstated, or when a delivery or review must judge work against it.
---

Read the request, ticket, and context first. Write the criterion they already imply:

- **Outcome:** what a user or caller can observe when it works.
- **Evidence:** how to check it. Use the strongest kind that fits: an objective pass/fail or a measurement; a rubric grounded in real examples; or the user's judgment, when only they can tell.
- **Constraints:** what must not change or break.
- **Stop:** when to stop and report.

Ask only when an open point changes what to build or what counts as success. Ask once, as a structured question if your harness offers one, with a proposed criterion: "What would you need to see working to call this good? I'd check X."

Use a number only when the request or real data gives it. Without a threshold, measure and report the value, or ask for one. Your own account of the work is not evidence: when judging work, follow [principle-prove-it-works](../../pstack/guidance/principle-prove-it-works/SKILL.md), and when a conclusion rests on a measurement, also [principle-explain-the-number](../../pstack/guidance/principle-explain-the-number/SKILL.md).

Keep the outcome and constraints fixed. Make the smallest change that meets the criterion, improve within the task's existing budget, then stop. Report each item as met (with evidence), unmet, unknown, or needs user judgment. A failed check never justifies a weaker criterion. This skill grants no new actions; costly fan-out still needs approval.

For a trivial, obvious, reversible fix, one sentence is the criterion.

Record it inline where the work already lives (brief, ticket `## Acceptance`, PR body): `Outcome / Evidence / Done or needs-judgment`.
