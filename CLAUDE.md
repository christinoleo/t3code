@AGENTS.md

## Fork rules (christinoleo/t3code)

- **Build on T3's built-ins; never reinvent them.** This fork exists to use what T3 Code already does. Before you design anything (the factory especially), find the built-in that covers it and use it: thread lineage and subagents, `delegate_task` and remote delegation, the ask tool and pending requests, linked issues and pull requests, settling and reviving a thread, notifications, Workflows, and skills such as `handoff`. Extend a built-in when it falls short; never build a parallel version. If nothing fits, say which built-ins you checked and ask Leo before building. Leo has had to repeat this many times: the custom Factory section, the factory's own Needs-you question, and its own stop and retry handling were all parallel versions of something T3 already had.

- **No numbered database migrations.** This fork merges `pingdotgg/t3code` regularly, and the migrator skips every id up to the highest recorded and refuses to start on a name mismatch (`apps/server/src/persistence/Migrations.ts`). A fork-only migration id therefore breaks startup on a later upstream merge, whatever number it uses. Create fork-only schema idempotently at server startup instead (`CREATE TABLE/INDEX/TRIGGER IF NOT EXISTS`, after the numbered migrations, backfilling only when the object was just created). Decide this yourself; it is not a reason to stop for a human.
- **Don't run the evals.** They call paid model APIs, and this fork has no budget or key for them. When a change touches model-facing text, still add or update the eval case the [Evals](AGENTS.md#evals) section asks for, but don't run it. Say in the PR that it didn't run, and have the reviewer judge the wording from the diff. Missing evals are never a reason to stop for a human.

### Mistake rules

Each rule a maestro review caught twice, and what enforces it. When a correction repeats a rule here, move its enforcement up a level (architecture, types, lint, test) instead of rewording it.

| Rule                                                                                                                     | Enforced by                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A new test or scenario must not repeat what an existing one covers, wrapped functions included                           | The PR body's **Tests** list ([maestro-worker](workflow/skills/ak/maestro-worker/SKILL.md) step 5), checked by [maestro-reviewer](workflow/skills/ak/maestro-reviewer/SKILL.md) step 4                                                                                                         |
| A comment says only what the code can't: no doc that restates a name or body, no test comment that narrates an assertion | `t3code/no-low-value-comments` for the mechanical shapes; the rest, which no lint can tell from a constraint, by the `no-comments` pass in [maestro-worker](workflow/skills/ak/maestro-worker/SKILL.md) step 5, run again by [review-change](workflow/skills/ak/review-change/SKILL.md) step 4 |
| An edit of one environment changes a folder icon only when it moved a thread there                                       | The required `reach` argument of `folderIconsPatchAfterEdit` (`packages/contracts/src/threadTags.ts`)                                                                                                                                                                                          |
| A workflow skill never overwrites a shared upload (`--clobber`)                                                          | `scripts/workflow-skills.test.ts`                                                                                                                                                                                                                                                              |

## Agent skills

### Issue tracker

Work is filed as tasks in T3's task store (`t3`), not as GitHub issues. See `docs/agents/issue-tracker.md`.

### Domain docs

Single context, glossary in `docs/internals/00_glossary.md`. See `docs/agents/domain.md`.
