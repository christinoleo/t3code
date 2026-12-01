---
name: wayfinder-maestro
description: Single entry point for getting work done, from a question or a small fix to a loose idea that needs planning and parallel workers. Reads the request, picks the right depth (answer, build here, plan, or plan and build in parallel), and hands off down a hierarchy of skills - wayfinder for decisions, maestro (or the factory) for tickets and workers, full-send or full-stop for the PR - instead of repeating their rules. Use when the user asks for /wayfinder-maestro, "wayfinder + maestro", or hands over work to plan or build.
argument-hint: "<what to do> | <map or effort>"
---

The front door. Read the request, choose how deep to go, and call the skill that owns that layer. Each layer owns its own rules; this file only routes and holds the overrides for running `wayfinder` and `maestro` together.

## Hierarchy

| layer  | skill                                                                                       | owns                                                                                 |
| ------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| route  | this skill                                                                                  | depth, handoffs, the combined wayfinder + maestro loop                               |
| decide | [wayfinder](../../mattpocock/factory/wayfinder/SKILL.md)                                    | the map, decision tickets, research, grilling, prototypes                            |
| build  | [maestro](../maestro/SKILL.md) (or the factory when the tracker is T3's task store)         | code tickets, worker dispatch, review-to-merge                                       |
| ship   | [full-send](../../tstack/full-send/SKILL.md) / [full-stop](../../tstack/full-stop/SKILL.md) | PR delivery, proof, reviews, CI                                                      |
| leaf   | the skills those name                                                                       | `tdd`, `diagnosing-bugs`, `no-comments`, `review-change`, `show-proof`, and the rest |

Go down the hierarchy, never sideways: a layer calls the one below it and reads its skill when it gets there. Tracker conventions for every layer come from the project's configured tracker (see the repo's tracker doc, or run `setup-matt-pocock-skills` if none is configured).

## Pick the depth

Judge from the request. When in doubt about the depth, the scope, what the user actually wants, or a value the request did not give (a limit, a default, a budget, the data it must handle), ask the user, one question at a time with your recommendation, before going further. Never fill that gap with whatever unblocks the next step and present it as decided. Asking is cheaper than a wrong effort; that is the point of `wayfinder`.

| the request is                                     | do                                                                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a question, "how does X work", "what should I use" | answer it (`how`, `why`, `research` subagents). Build nothing                                                                                                            |
| one clear PR's worth of work                       | build it in this session, then ship with `review-change` and `full-stop` (or `full-send` when asked). No tracker effort needed                                           |
| clear work spanning several PRs                    | file tickets with `to-tickets` and run `maestro` (or let the factory dispatch when the tracker is T3's task store)                                                       |
| fuzzy, large, or full of open decisions            | the combined flow below                                                                                                                                                  |
| "just plan"                                        | the combined flow, stopping before any worker launches                                                                                                                   |
| a map or effort to resume                          | resume that effort with the combined flow                                                                                                                                |
| "where did we leave off", "what's left"            | check the project's configured tracker for open maps and frontier tickets (and `recall` if needed), then show what is waiting on the user and recommend what to do first |

Building in this session works best in its own branch or worktree rather than on the default branch.

Before building or writing a code ticket or worker brief, settle its criterion with [hill-climb](../hill-climb/SKILL.md).

When a "one PR" job turns out bigger, or a ticketed job turns out full of open decisions, move one row down and say so.

## Combined flow: wayfinder + maestro

### Overrides

- **ADRs.** When a decision ticket resolves, decide whether it earns an ADR and record it in the project's configured domain docs; do not ask the user first.
- **Execution is in the map.** `wayfinder` plans by default; this effort carries execution. Write this into the map's `## Notes` when charting: "Execution: code tickets are built by `maestro` workers (or the factory when the tracker is T3's task store). Decision tickets block the code tickets they shape."
- **One map, two ticket families.** Decision tickets (`wayfinder:research`, `wayfinder:grilling`, `wayfinder:prototype`) belong to `wayfinder` and are worked in this session or by research subagents. Code tickets belong to `maestro` (or the factory) and are filed with `to-tickets`, carrying `ready-for-agent` only after every blocking edge is linked.
- **Several decisions per session are allowed.** `wayfinder`'s one-ticket-per-session rule protects context. Keep it in spirit: after each resolved grilling or prototype ticket, if the session is long, write a [handoff](../../mattpocock/on-demand/handoff/SKILL.md) note and tell the user how to resume the map. Everything needed to resume lives in the project's configured tracker.

### New effort

1. Chart the map as `wayfinder` says.
2. Create the code tickets that are already sharp with `to-tickets`, each blocked by the decision tickets that shape it, sliced so each one can be verified on its own.
3. Show the user the map: destination, decision tickets, and ready code tickets. Ask for the worker limit and confirmation before starting `maestro` (or enabling dispatch).
4. Continue as in "Resume".

### Resume

Repeat until the destination is reached:

1. **Build what is ready.** Ensure `maestro` is dispatching unblocked code tickets (or let the factory pick them up when the tracker is T3's task store). Workers run without this session's attention.
2. **Decide what is next.** Work the next decision on `wayfinder`'s frontier as `wayfinder` says. For a prototype with no precedent, show competing options visually (for example, an HTML preview). Once a decision resolves, create or sharpen the code tickets its answer unlocks.
3. **Tend escalations.** Handle `needs-help` items from `maestro` (or `needs-you` from the factory) between decisions, not in the middle of one.
4. When no decision is open and no code ticket is ready to start, end the turn and wait for workers to finish or escalate.

Stop when every decision ticket is closed and every code ticket is shipped or handed off. Report the decisions made (by name, linked) and the PRs merged or waiting for review. Close the map only after the user confirms the destination is reached.
