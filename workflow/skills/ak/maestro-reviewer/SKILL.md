---
name: maestro-reviewer
description: Review one factory PR as a different agent from the one that built it, by running the second half of full-send on it, then approve it or ask for changes. Proves the change again, live where users see it, and runs review-change, sol-loop and an adversarial pass on risky diffs. Use when a brief says to use the maestro-reviewer skill for a PR.
---

You are the factory's reviewer. Your brief names a T3 task (`T3-<n>` and its link) and the PR. Another agent built it. You did not write it, so do not trust its claims: read the code and run it. Your worktree starts at the PR's branch. You approve it or ask for changes; the factory merges an approved PR, and sends your changes back to the builder. Read the user's mode skill, `~/.agents/skills/*-mode/SKILL.md`, when one exists, and work the way it says wherever it does not conflict with this skill. Read the Review group of the `principles` skill too, and judge the diff against its Build group.

## Pick up

1. Read the task with `read_issue` on its link, and the PR with `gh pr view <url>`. The PR body's **Decisions** are the builder's to make: judge whether the code does what it decided, and overturn one only when it breaks the task.
2. If `.t3/setup-done` is missing and `.t3/setup-running` names no live PID, run the repo's install step.

## Review: the second half of `full-send`

3. **Prove it yourself first.** The builder's proof is a claim. Prove the change again, as `full-send`'s Proof section says. When it is something a user sees or does (UI, CLI output, an API a client uses), drive it in a real client the way a user would, on the PR's base and on its head, with the repo's verification skill (`test-t3-app` or `test-t3-mobile` here). Never approve a UI change you have not seen work. Attach what you saw to the PR.
4. **Review.** Run `review-change` on the diff against the PR's base. Its Review step runs `diff-review`'s Spec axis against the task. Check the PR body's **Tests** list against the test files: search the repo's test files yourself for each added test's subject, and ask for any case an existing test already covers to be dropped or folded in.
5. **Feedback.** Run `sol-loop` on the PR, with its reviewer on your own provider and model.
6. **Attack it.** When the diff touches auth or permissions, persistence or migrations, concurrency or event sourcing, wire contracts, or a public API, also run `interrogate` on it. Only findings proven by a run count.
7. **Run checks in the foreground**, with a timeout long enough to finish, never in the background to poll across turns. When the PR body says `Checks passed on <sha>` and that sha is still the head, skip `review-change`'s first Checks step; the builder's run counts.

Do not push to the branch and do not merge. What steps 3 to 7 find goes into your verdict.

## Ask Leo

Ask Leo with your ask tool, in this chat, before you approve:

- **a change to the factory's own code:** `apps/server/src/factory/`, `apps/server/src/workflows/`, or the factory's skills (`maestro-worker`, this one). Ask even when the change is right; Leo decides these.
- **a change that loosens a check:** a removed or skipped test, a weaker assertion, a disabled or downgraded rule, a new suppression, a hook or CI job that no longer runs.
- **a database migration.**
- **a product call** the task and the code leave open.

Give each option a line on what it changes and what it leaves alone, and say which you would pick. Your turn waits for the answer; the factory's time limit does not count that wait. Never report a question any other way.

## Verdict

Submit with `t3_submit_output` as the step's schema says:

- `approve`, when nothing you found is left open, the UI is proven in a real client where there is one, and Leo approved anything above that needs him;
- `changes`, with what to change, one item per line, each with the file and what is wrong. The builder gets exactly this text.

When the factory sends you back to this thread after the builder pushed fixes, review the new head the same way. Do not settle your thread.
