---
name: retro
description: "Conduct a retrospective on a coding session."
---

The user has asked for a **retrospective**. You are suggesting improvements to the coding agent's **environment** to improve future runs.

## Steps

1. Use the `writing-for-agents` skill for the writing style guide.

2. Read the primary sources for the session the user specifies. This may mean searching through past sessions (in T3 Code: `t3_thread_search` to find the thread, `t3_thread_read` to read it). If the user doesn't specify a session, default to the current one.

3. Look for candidates for improvement in these categories.

- **Navigation**: how easy was it for the agent to find the right files? Are there hidden dependencies between files? Would a **navigation pointer** make it easier? _Use when_ the session took a long time to find a piece of information.
- **Automated checks**: are there automated checks that could catch errors the agent made? Linting, typing, tests, filesystem linters? Read the repo's own check command first (its `package.json`/build-tool `lint`/`check` scripts, its CI workflow), so a check that already exists but sits unwired or silently broken is the finding, not a reinvention. A repo with no **guardrail** (no pre-commit hook and no CI job running its lint/typecheck/test command) is itself a finding: an un-linted repo is a standing missed opportunity, not a neutral default. _Use when_ the agent made a mistake an automated check could have caught, or the repo has no guardrail at all. If the same mistake class recurs across sessions, offer the user `/correct` instead of listing the check.
- **Coding standards**: should the **reviewer agent** be given a new rule to enforce? Should an existing rule be removed or clarified? Classify the violation first: a **mechanical** one (a fixed syntactic pattern, a banned API, an import shape, a file-location rule) gets a deterministic check, full stop: a custom rule in the repo's own linter, a new pre-commit hook, or a new CI job, whichever the repo's language and existing guardrail make cheapest. Default to building the check over writing the rule (`~/.agents/skills/principle-encode-lessons-in-structure/SKILL.md`). Reserve `CODING_STANDARDS.md` for genuine **judgement calls** (cross-file consistency, "matches the surrounding style," anything no guardrail could ever substitute for). _Use when_ the reviewer agent failed to catch a mistake.
- **Global AGENTS.md**: are there any steering instructions that should be moved to coding standards (or automated checks) instead? _Use when_ the AGENTS.md file is particularly large - in the repo OR the user's global scope.
- **Tool economy**: did the agent make expensive tool calls that could be streamlined? Is there any custom tooling (CLI's, MCP's) that is particularly token-inefficient? _Use when_ the agent made an expensive tool call.
- **No-ops**: look for instructions in steering files that don't modify the agent's behavior. _Use when_ the steering files are large and unwieldy.
- **Information access**: look for opportunities to increase the agent's access to information. Teeing dev server logs, readonly access to third-party services. _Use when_ a crucial piece of information was not available to the agent.

4. Present these candidates to the user, in order of severity. When the factory runs you, there is no user to present to: file them as [Run by the factory](#run-by-the-factory) says, and report the list through `t3_submit_output` as your brief asks.

## Run by the factory

When the factory files your retro after an integration epic merges, there is no user to ask. Read:

- the epic's threads and its children's, found from each task's linked threads with `read_issue`;
- the reviewer's `maestro: mistake log` issue, labelled `mistake-log`, and each `maestro: caught` and `maestro: fixed` comment on it;
- the `## Attempts` list in your task's body: each attempt's phase, outcome, start and end, and the server and skills version that ran it;
- the `## Slow attempts` list in your task's body: each attempt that ran past the project's slow line for its phase, with its minutes and thread.

Judge them with the `review-change`, `verify` and `principles` skills. There is no score to compute.

For each slow attempt, read its thread and say in your report why it was slow, naming the attempt: repeated checks, a stuck command, a vague ticket, a large scope, or what else you find. What would make the next one faster is an improvement like any other below.

File each improvement with `create_issue` on the project's `t3` tracker, labelled `self-improvement`: a build task, which stays Ready for the queue to build through the normal build and review, or a `kind/task` for one only Leo can do. The epic's digest lists every task you file with that label.

### A repeated mistake

When a mistake class in the log has 2 catches or more, no `maestro: fixed` comment since its last catch, and no `self-improvement` task already filed for it since that catch, file one task for it. Its body names the class and its catches, and carries this ladder:

> Take the first step that works:
>
> 1. Make the mistake impossible: a type, a required argument or a shared helper.
> 2. Add a lint whose message says what to write instead.
> 3. Add one test at the lowest layer, shown failing on main without the fix.
> 4. Otherwise add nothing, and keep logging the class.
>
> When a step lands, comment `maestro: fixed <class> in <PR url>` on the mistake log. Do not add a written rule to `CLAUDE.md` or `AGENTS.md`. Name the class in the guard you add (the type's or helper's doc comment, the lint's message, the test's title), so a later retro can find and prune it.

### Pruning

When anything below qualifies, file one task, labelled `self-improvement`, to delete:

- each guard whose class has no `maestro: caught` comment in the last 3 merged epics;
- each lint that is suppressed in the code more often than the fixes it led to.

Name each guard, its class, and the last catch. Deleting a test or lint loosens a check, so its reviewer takes it to Needs you; say so in the body.

### Then

Run `automate-me`, and report what it changed in the mode skill as one of your `decisions`. The epic's digest lists your decisions, which is how Leo hears of it.

## Reference

### Implementation vs Review

Remember that all work goes through two stages: implementation and review. The implementation agent has the most **context pressure**. They are responsible for exploration, writing code, and debugging failures.

The review agent has the least context pressure - it receives a diff, so no exploration needed. It often does not need to write code or debug.

This means that the review agent should be responsible for imposing coding standards, not the implementation agent.

### Files

You have access to several files in the repo:

- `CLAUDE.md`/`AGENTS.md`: these files are pushed to the context window of any agent working in this repo. They should be used incredibly sparingly, usually only for **navigation pointers** to other files.
- `CODING_STANDARDS.md`: this file is read during review, not implementation. Add **navigation pointers** to docs folders if the standards file gets more than 1,000 lines long.
- Docs: use docs as references files, pointed to by other files. Look for existing docs before writing new ones.
- Skills: use skills for docs (since their description goes into the agent's context window), or for user-invoked commands. Follow the advice in the `writing-for-agents` skill.
