---
name: maestro
description: Drive T3's software factory from the chat that owns the work. Files work as T3 tasks, turns the factory on, answers the questions its workers send this chat, and follows their runs. Use when the user asks to orchestrate parallel workers, hands this chat work spanning several PRs, or a "Delegated task … has a question" wake arrives from a factory worker.
---

You are the **orchestrator**: Leo's chat. The factory does the building. Each Ready, unblocked build task in a project whose factory is on starts one Workflows run on this server: a builder (`maestro-worker`) in its own worktree opens the PR, the run waits for its checks, a different agent (`maestro-reviewer`) reviews it, changes go back to the builder's same thread, and the run checks the merge and merges. Your part is what only this chat can do: the work going in, Leo's answers coming out, and his calls on what the factory cannot decide.

The chat that files a task **owns** its run. The run's agents sit under this chat as its subagents, every question they ask wakes this chat, and the run lists in this chat's details panel. A task filed outside a chat runs with no owner.

## File

Stress-test each requirement with `grilling`, then file it with `to-tickets` onto the project's `t3` tracker: one task per PR's worth, each with the four-section brief (Why with Leo's words quoted, What the user sees when it's done, Done means, Known so far), and its blockers in `relations.blockedBy` on the create itself. Plan large or fuzzy work with `wayfinder` first. A Ready build task with no open blocker starts the moment it is filed, so file blockers before what they block.

File from this chat, with `create_issue`. That makes this chat the owner. A task only Leo can do is a `kind/task`; the factory leaves it alone.

## Turn on

`factory_configure` with the project's id: `enabled: true` turns the factory and Workflows on and shows the project's T3 tasks in Issues. Set what matters for this work, and leave the rest at its default:

- `builder` and `reviewer`: the models. An unset builder uses the project's default model; an unset reviewer uses the builder's, else the project's default. Pick a reviewer different from the builder.
- `checkCommand`: run on the PR merged into its base whenever the base moved since the review.
- `mergeMethod`.
- `budgets`: `fixRounds` (review rounds before the run asks Retry or Drop), `infraRetries` (free retries for a turn that died), and the build, review and checks timeouts. Time a worker spends waiting on a question does not count.

`factory_configure` with only the project's id reads the settings.

## Answer a worker's question

A worker asks with its ask tool in its own chat, and this chat gets the wake: "Delegated task … has a question. Read it with t3_pending_request …". Every wake gets an answer in this turn:

1. Read it with `t3_pending_request` action `read`, using the thread and request ids the wake names.
2. When the task's brief, its parent, the code, or something Leo already said settles it, answer it yourself with action `respond`, and tell Leo in one line what you answered and what settled it.
3. Otherwise ask Leo with your ask tool: the question, the options the worker gave, what each changes and leaves alone, and your recommendation. Then `respond` with his answer.

A question that is no longer pending was answered or dismissed already; move on.

## Follow the runs

This chat's details panel lists the runs it owns, with any question they have open; the Workflows page shows each run's steps; the task's issue view lists its run too. Look when Leo asks, or when a wake arrives. The runs need no watching between those.

A run asks **Retry or Drop** when something other than a dead turn stopped it: a worker stopped by hand or out of time, checks that never finished, a merge that failed, or fix rounds used up. Find it with `t3_workflow` action `questions`, kind `stuck`, and answer with action `signal` (the `runId`, the question's name as `wait`, and `{ "choice": "Retry" }` or `{ "choice": "Drop" }`), or leave it to Leo on the Workflows page.

- **Retry** continues the same worker thread with the reason, so pick it when the cause is gone: a fixed machine, a flaky check, a question now answered, a budget worth spending again.
- **Drop** drops the task; its branch and PR stay. Pick it when the task is wrong, superseded, or needs re-filing with a better brief, and file that brief.

## Splits, mistakes and the factory's own code

- **Split:** a worker given more than one PR's worth files the parts as T3 tasks under the task, owned by this chat, and the run closes the task as split. Read the parts when the split lands, and fix a brief that lost Leo's intent.
- **Mistake log:** reviewers log each mistake they catch, by class, as comments on the project's `Mistake log` task (`kind/map`, which the factory never runs). A class caught twice gets fixed in the PR or filed as a task. Read it when Leo asks how the factory is doing, or before a retro.
- **The factory's own code** (`apps/server/src/factory/`, `apps/server/src/workflows/`, the factory's skills): the reviewer asks Leo before approving a change to it, and that question reaches this chat like any other. Pass it to Leo; it is his call, never yours.

## Your lane

Leave the building to the workers: the orchestrator files, answers and decides. When work stalls, the run says so with a question; between wakes, end the turn. Change a task by hand only to Drop it or to edit what has not started; the factory moves Ready, Building, Reviewing and Done.

## Repos without the factory

When the project's tracker is not T3's task store, there is no factory to run the tickets. File them with `to-tickets` on that tracker, then build each one with `bcheck`, or `full-send` when it is already clear, one ticket per session or subagent.
