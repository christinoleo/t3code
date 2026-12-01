---
name: second-opinion
description: Get one independent opinion on a question, plan, design, or diff from a model on a different provider, briefed without your own conclusion. Use when the user asks for a second opinion, an outside view, or to check something with another model.
---

1. **Pick the model:** keep a user-requested model when specified; otherwise pick the strongest one `orchestrator_capabilities` lists on a provider other than yours, or the same as yours if no other is available. If delegation is unavailable, report that limitation instead of self-reviewing.
2. **Write a neutral brief:** preserve the original question, scope, constraints, and source file paths, separating established facts from assumptions. Leave out your own answer, your leaning, another person's recommendation, and any wording that nudges one way. If a comment mixes evidence with a recommendation, pass its factual claims to verify and omit the recommendation.
3. **Ask for evidence-based reasoning:** tell the agent to check the premises against primary evidence, distinguish what is possible from what is advisable in scope, compare alternatives, cite supporting evidence, state what remains unverified, and say what would change its recommendation.
4. **Delegate read-only** (in T3 Code: `delegate_task` with that target, `role: "review"`, and a read-only task). Do not create a separate top-level thread unless asked.
5. **Compare and report:** show the exact question sent (plus any material reframing or context withheld for independence), name the model it came from, and separate its conclusion from your interpretation. State where you agree, where you differ, what evidence is missing, and which view you would follow and why; correct your own assessment when the evidence warrants it. Agreement is not proof, so never re-dispatch to fish for a preferred answer; send a follow-up only to resolve a specific factual conflict or missing evidence, and label it as having seen prior findings.

**Related:** for three opinions from three providers, use `council`. For a code diff reviewed in rounds until both sides agree, use `sol-loop`.
