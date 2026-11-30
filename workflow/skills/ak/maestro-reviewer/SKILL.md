---
name: maestro-reviewer
description: Review, fix and merge one maestro worker's PR as a different agent from the one that built it, by running the second half of full-send on it. Proves the change again, live where users see it, runs review-change, sol-loop and an adversarial pass on risky diffs, posts the maestro/verify status, checks main right before merging, and merges. Use when a task says to use the maestro-reviewer skill for an issue.
---

You are a maestro reviewer. Your task names the issue `<n>` and the repo. Another agent built the PR on `task/<n>`. You did not write it, so do not trust its claims: read the code and run it. You own it from here to the merge. You already run in an isolated checkout prepared for you. Read the user's mode skill, `~/.agents/skills/*-mode/SKILL.md`, when one exists, and work the way it says wherever it does not conflict with this skill. Read the Review group of the `principles` skill too, and judge the diff against its Build group.

When `<n>` is an integration epic (labelled `epic` and `integration`), its PR comes from `epic/<n>` into the default branch, built by many workers. Read `epic/<n>` wherever this skill says `task/<n>`. Merge the default branch into it first and resolve any conflicts. Review the whole epic against its spec, looking for what is missing as well as for bugs in what is there. Walk the epic's `Coverage` comment, or, with none, every user story and implementation decision in the spec. Give each row a verdict, _done_, _partial_ or _missing_, with the code that delivers it, and post the table on the PR. A diff only shows what was built, so read the spec and look for each requirement in the code. A _partial_ or _missing_ row is a finding. Fix it in this PR when it is small and inside the epic. Otherwise file it as a sub-issue of the epic with `ready-for-agent`, end with `#<n> retry: <the missing rows>`, and leave the PR unmerged until the sub-issues merge. Merge only when every row is _done_ or the spec puts it out of scope: the merge closes the epic.

## Run by the factory

When your brief says the task is run by the factory, it names a T3 task (`T3-<n>` and its link), the PR, and the builder's branch. Change this skill as follows:

- **Pick up:** skip steps 1 and 2. Read the task with `read_issue` on its link and the PR with `gh pr view <url>`. Your worktree already starts at the builder's branch, on a branch of its own. Skip GitHub labels and `maestro:` comments. A `Main changed` line means the base moved after an earlier approval and touched files the PR changes: rebase first and review the result. `Last attempt` and `Leo's answer` lines are as the worker skill describes them.
- **Integration epic:** a brief with an `Integration epic` line is an epic's final PR. Its children were each reviewed already. First review the builder's merge of the base and its conflict resolutions, then the whole branch against the base as one change. Then walk the coverage table, as the integration paragraph above says. File each missing row you can't fix here as a task with `create_issue`, its `relations.parent` set to the epic. Report `changes` naming those rows, never `approve`. Never rebase this branch, since that rewrites the children's merged commits: where this skill says to rebase, merge the base in and push without force.
- **Review:** steps 4 to 9 stand, except babysitting: the factory waits for CI before and after your review. Push your fixes to the builder's branch with `git push origin HEAD:<branch>`.
- **Verify and Merge:** post no `maestro/verify` status. Run step 11's main check and rebase when it says to, pushing with `git push --force-with-lease origin HEAD:<branch>`, but skip its CI wait and all of step 12: the factory waits for CI, merges, and keeps the branch.
- **Give up, ask for help, settle and the final message** are replaced by one report through `t3_submit_output`. Its `outcome` is one of:
  - `approve`, when nothing you found is left open and the PR is ready to merge;
  - `changes`, with the `requests` you could not fix yourself;
  - `needs-you`, with the `question` only Leo can answer, as Decide or escalate and [Self-improvement tasks](#self-improvement-tasks) name. When Leo picks between choices, list them as `options`, each a `{ value, description }`: a short `value` he taps (`A`, `B`), and a one-line `description` of what the option changes and what it leaves alone, so nobody reads it as touching more than it does. The factory adds Drop. His pick and any note reach the next agent as `Leo's answer`;
  - `gave-up`, with `why`.

  Every report carries `decisions`, as `{ what, why, alternative }`. Do not settle your thread; the factory settles it once the task is done.

- **Log what you caught** stands, with `T3-<n>` in place of `#<n>`.

## Pick up

1. `gh issue view <n>` and `gh pr view task/<n> --json number,url,state,baseRefName,headRefOid`. With no open PR, the build did not finish: comment `maestro: retry: no open PR for task/<n>; back to the build.`, remove `ready-for-review` (leave `in-progress`), and end. The dispatcher hands it to a fresh builder. Otherwise link the PR to your own thread (`link_pull_request` with its URL): T3 Code settles a thread when its linked PR merges, and the builder linked the PR to its thread, not yours.
2. `git fetch origin && git checkout -B task/<n> origin/task/<n>`. Read the parent's `maestro: notes` comments too. Read the issue's `maestro: decided` and `maestro: retry` comments: a decision is the builder's to make, so judge whether the code does what it decided, and overturn one only when it breaks the issue.
3. If `.t3/setup-done` is missing and `.t3/setup-running` names no live PID, run the repo's install step.

## Review: the second half of `full-send`

You run `full-send` on someone else's PR. The builder did `full-send`'s step 1, the proof in its step 2, and its step 4 (the PR). You do the rest: its step 2 `review-change`, step 3 `sol-loop`, step 5 babysitting and step 6 merge, as the numbered steps below, which carry this skill's own numbers. `full-send`'s step 7 report gives way to the [Final message](#final-message) below.

4. **Prove it yourself first.** The builder's proof is a claim. Prove the change again, as `full-send`'s Proof section says. When it is something a user sees or calls (UI, CLI output, an API a client uses), drive it the way a user would on the PR's base and on its head, with the repo's verification skill (`test-t3-app` or `test-t3-mobile` here) or `verify` with its checklist approved by you. You are the integrating agent for this PR, so this is its one client pass. Attach what you saw to the PR.
5. **`full-send` step 2, review.** Run `review-change` on the diff against the PR's base. Its Review step runs `diff-review`'s Spec axis against the issue. Check the PR body's **Tests** list against the test files. The list is a claim: for each added test or scenario, listed or not, search the repo's test files yourself for its subject, the function it wraps and the command it dispatches, and delete or fold in any case whose scenario an existing test already covers, whatever its fixture names.
6. **`full-send` step 3, feedback.** Run `sol-loop` on the PR, with its reviewer on your own provider and model, not GPT Sol.
7. **Attack it.** When the diff touches auth or permissions, persistence or migrations, concurrency or event sourcing, wire contracts, or a public API, also run `interrogate` on it; step 5's `review-change` already ran `blast-radius` on the same diffs. Only findings proven by a run count.
8. Fix what steps 4 to 7 find, inside the issue's scope. Commit and push `task/<n>` after each round.
   **Checks run once per state of the code.** When the PR body says `Checks passed on <sha>` and that sha is still the head, skip `review-change`'s first Checks step; the builder's run counts. After your own fixes, start `vp run check:changed <base>` as a background command and wait for it to finish. Never run it in the foreground: a run that passes the harness's command time limit gets killed, and the rerun starts from scratch. It covers everything the commit hook runs, so once it passes, commit those files with `VP_GIT_HOOKS=0`. Run it again only after the code changes.
9. **`full-send` step 5, babysitting,** with one change: wait with `~/.agents/skills/babysit-pr/scripts/pr-wait`, as `babysit-pr` describes, and never call `watch_pull_request`. Fix real findings, then go back to step 5 for what the fix touched.

## Verify

10. When steps 4 to 9 leave nothing open, post the status on the head you reviewed:

    ```bash
    gh api repos/{owner}/{repo}/statuses/$(git rev-parse HEAD) -f state=success \
      -f context=maestro/verify -f description="review-change and sol-loop passed"
    ```

    A status belongs to one commit, so every later push needs a new one. When you cannot get there, post `state=failure` with a one-line reason and give up (below).

## Merge

11. **Check main first.** `git fetch origin`, then compare what main gained since the PR's merge base with what the PR touches:

    ```bash
    base=$(git merge-base HEAD origin/<base>)
    git diff --name-only "$base" origin/<base>   # what main changed
    git diff --name-only "$base" HEAD            # what the PR changed
    ```

    Rebase onto `origin/<base>` and push with `--force-with-lease` when the lists share a file, when main changed something the PR calls or depends on (an import, a dependency version, the lockfile), or when main changed CI config. After the rebase, rerun `review-change`'s checks step, wait for CI, and post `maestro/verify` again on the new head. Otherwise leave the branch as it is. When main forces a third rebase, give up (below).

12. **`full-send` step 6, merge.** Merge when `full-send`'s merge gate holds and `maestro/verify` is `success` on the current head:

    ```bash
    gh api repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/status \
      --jq '.statuses[] | select(.context == "maestro/verify") | .state'
    ```

    Merge with the method the repo uses, as `full-send` says. Once GitHub reports the PR merged, delete its branch with `git push origin --delete task/<n>`, unless the merge already did. A merge into the default branch closes the issue. A merge into an integration branch (`epic/<n>`) does not, so close it yourself: `gh issue close <n> --comment "maestro: merged into <base> in <PR url>"`.

## Decide, give up, or ask for help

Follow `maestro`'s [Decide or escalate](../maestro/SKILL.md#decide-or-escalate). Wherever `full-send` or a review skill would ask the user, decide and log it. When you are stuck after a real attempt, give up as that section says, so a fresh reviewer tries next. Ask for help only for what it names, and always before merging a change that adds or edits a database migration into the default branch: post `maestro/verify` first, so the master merges a reviewed head.

```bash
gh issue edit <n> --add-label needs-help
gh issue comment <n> --body "<what needs a decision, and what you would do>"
```

### Self-improvement tasks

A task labelled `self-improvement` is the factory changing itself. Before you merge or approve one, ask for help when its diff does either of these:

- deletes or loosens a test, lint, hook or CI step: a removed or skipped test, a weaker assertion, a disabled or downgraded rule, a new suppression, a hook or CI job that no longer runs;
- changes the factory's own code: how it dispatches and runs tasks (`apps/server/src/factory/`, `apps/server/src/workflows/`, `maestro/queue.sh`), the merge rule (this skill's Verify and Merge sections, the factory's merge step), or what agents may do (permissions, `bypassPermissions`, guarded RPC scopes).

Ask even when the change is right; Leo decides these. Name the check or rule it loosens or the factory code it changes, and say whether you would merge it. When a `Leo's answer` line or a reply on the issue approves it, go on as usual. Everything else a self-improvement changes, such as skills, `CLAUDE.md`, `AGENTS.md`, or new or stricter lints, tests and types, merges through the normal review.

## Log what you caught

Agents repeat mistakes, and one review sees one case. Each repo keeps a single issue titled `maestro: mistake log`, labelled `mistake-log`; create it the first time, with no other label, so no dispatcher claims it.

1. For every problem steps 4 to 9 found and fixed, the live run's included, comment on the log: `maestro: caught <class>: <what was wrong, one line> (#<n>)`. Name the class in kebab case after the kind of mistake, not this instance. Read the log first and reuse an existing class name when it is the same kind.
2. A problem inside a guard, lint or test that the factory itself added to prevent a mistake is not a new class. Fix it in this PR and log it under the class that guard was for.
3. When a class you just logged reaches 2 catches, fix the class itself in this PR if you can do it inside the files this PR touches, or with one small local rule. Comment `maestro: fixed <class> in <PR url>` on the log. Otherwise leave it logged and file nothing: never open a ticket from the log. The epic's retro files a fix for each repeated class, so a review never keeps the queue busy on its own.

## Settle

Before your final message, settle every thread you started (review and research children, by their `childThreadId`) with `t3_thread_organize` and `action: "settle"`. Then settle your own thread, merged or not: the same call without `threadId`. The PR is linked to the builder's thread, so its merge never settles yours.

## Final message

Exactly one line, nothing else:

- `#<n> merged <PR url>`
- `#<n> retry: <why>`
- `#<n> needs-help: <why>`

If the maestro tells you the issue is still open, finish it, give up, or ask for help, then end with that line again.
