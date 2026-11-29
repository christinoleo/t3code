# What T3 and upstream already provide for "a thread hands work to agents elsewhere"

Research for christinoleo/t3code#187, map #179 ("factory as dispatch with orchestration").

Read at fork `978674ff2c`, which has `upstream/main` (`df2cbe3961`, 2026-11-29) fully merged in. Fork-only code was found by diffing against `upstream/main`: `apps/server/src/factory/`, `packages/contracts/src/factory.ts` and `apps/web/src/components/factory/` do not exist upstream. Everything else cited below is upstream code, apart from small fork patches to `workflowAgent.ts` (`readOnly`, `AgentFailure`).

## Short answer

Upstream already has both halves of "dispatch with orchestration", but as two separate products that don't know about each other:

- **`delegate_task`** is the dispatch half. The thread that holds the context writes `task`, and the tool warns that the child gets nothing else. The child carries lineage back to its parent, also across machines. The parent is woken when the child finishes or asks a question, and the child is settled when it's done. The child is not a durable pipeline, though: there is no queue, no review, no retry and no PR watch (a subagent is refused one), and a remote child can't have its own worktree.
- **Workflows** are the orchestration half. They give durable runs with agent steps (including on linked machines and in worktrees), FIFO pools and concurrency, `ask` questions under **Needs you**, `pullRequests.wait` and `pullRequests.act` (merge), issue and PR triggers, a key-value `store`, and `subject`. What they lack is a link to the thread that started them. `t3_workflow start` records no caller, never wakes it, and never sets a subject.

The fork's factory is itself a workflow (`factory-task` plus a one-minute `factory` tick) built on those primitives. It doesn't duplicate the engine. It duplicates the input side: its own task store and SQL tables, a GitHub mirror, its own polling intake and its own source-thread derivation. Upstream already has a thread-to-run pointer (`subject: { threadId }`). Upstream Ideas discussion #43309 proposes exactly the map's model: "a run started from a thread behaves like that thread's subagent".

## Inventory

### 1. `delegate_task` (local)

- **What it does.** It starts one child thread with only `task`. The tool's own text reads "Start one child agent with only `task`. No parent history." (`apps/server/src/mcp/toolkits/orchestrator/tools.ts:89-91`). The input carries `task`, `target` (provider, model, `environmentId`, `projectId`), `isolation: shared|worktree`, `mode: async|wait` and the permission modes (`packages/contracts/src/orchestratorMcp.ts:171-202`). The result has a `workState` and the child's summary (`:217-240`). `task_status` and `task_cancel` sit beside it (`tools.ts:103-129`). Cancelling stops the child's turns, its delegates and its PR watches.
- **Lineage.** The child gets `lineage.relationshipToParent = "subagent"` with `parentThreadId` and `rootThreadId` (`packages/contracts/src/orchestrationV2.ts:191-199`). It is hidden from thread lists and lives in its parent's view (`:205-208`). `isDelegatedAppThread` covers both local subagents and remote `delegatedFrom` threads (`:616-619`).
- **Wakes and questions.** A finished child wakes the parent ("Completion wakes this thread", `orchestratorMcp.ts:206-207`). `DelegatedTaskQuestionReactor` sends a child's pending questions to its parent (`apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts:96-146`).
- **Settle.** Delegated threads auto-settle even when automatic settlement is off, once the parent is done or holds the child's result (`apps/server/src/orchestration-v2/ThreadSettlementService.ts:386-405`).
- **PR watching.** A subagent can't watch a PR: `PullRequestWatchFromSubagentError` says "Its parent thread owns the pull request" (`apps/server/src/pullRequest/PullRequestWatchService.ts:38-45`, enforced at `:116-118`, user doc `docs/user/subagents.md`).
- **Limits.**
  - The parent must have an active run that belongs to the calling provider session (`apps/server/src/peer/RemoteDelegation.ts:281-289`, the same rule applies locally). A scheduled task or a workflow can't own a child.
  - There is no queue or concurrency cap, no dependency order, no review and no retry.
  - Delegating to another local project is not on main. It is open as upstream PR #28859.

### 2. Remote delegation (`delegate_task` with `target.environmentId`)

- **What it does.** It launches `t3_thread_launch` on the linked machine, stamped with `delegatedFrom: { environmentId, threadId, title }`, so the remote thread shows its parent and offers a link back (`RemoteDelegation.ts:368-387`; schema `orchestrationV2.ts:143-152`). It records a `delegated_task.remote.request` task here with a `remoteChild` (`RemoteDelegation.ts:397-418`), and a follower watches it until it ends, including after a restart (`:57-61`, `:978-1018`, `:1106-1114`). Cancel and Stop stop the remote thread too (`:600-640`, `:1019-1090`). A remote delegated thread settles once its own work is done (`ThreadSettlementService.ts:396-398`).
- **So parent and child already work across machines.** Lineage crosses machines (`delegatedFrom` there, `remoteChild` here), and so do the wake, cancel and settle.
- **Limits.**
  - `isolation: "worktree"` is refused remotely (`RemoteDelegation.ts:295-303`). Upstream Ideas discussion #31920 asks for it, and two forks have implementations.
  - A crash between the remote launch and the local record leaves an untracked remote thread (`:434-436`). Upstream PR #30249 (open) fixes it.
  - Only a live thread run can delegate (see 1).

### 3. Thread lineage, generally

- `OrchestrationV2AppThreadLineage` holds `parentThreadId`, `relationshipToParent` (`fork | subagent | null`), `rootThreadId`, `sideChat` and `workflowStep` (`orchestrationV2.ts:191-199`).
- `OrchestrationV2WorkflowOrigin` holds `{ environmentId, runId, workflow, step }` and is stamped on a workflow's agent thread as `workflowRun`. It works across machines, because `environmentId` is where the run lives (`:166-177`, `:523`).
- `OrchestrationV2LinkedSender` records the remote thread that sent a message (`:154-163`).
- **Limit.** Nothing links a workflow run back to the thread that started it. That pointer exists only as an optional `subject: { threadId }`, which only the workflow body or `start()` can set (`apps/server/src/workflows/WorkflowForge.ts:195-210`, `:271-275`). The research for #180 already concluded "keep workers as `workflowStep` and add a source pointer".

### 4. Workflows engine (Labs)

User doc: `docs/user/workflows.md`. Author reference: `skills/t3-workflows/SKILL.md`.

- **Durable runs.** A body replays after a restart, and every effect goes through a journaled `step` (`apps/server/src/workflows/workflow.ts:1-2`, `:277`). A failed step pauses its run until someone resumes it (`:45-53`). It also has `sleep`, `wait` and signals (`:369`, `:670`), `invoke` and `start` for child runs (`:911`, `stepServices.ts`), `onEnd`, `title`, `tags` and `subject` (`:781-854`), plus a shared `store`.
- **Agent steps.** `agent(name, { brief, project | thread, returns, model, workspace, runtimeMode, interactionMode, readOnly, environment, issue, timeout, quiet })` runs a hidden thread you can open live (`workflowAgent.ts:520`). A dead turn is retried once. An agent that gives no valid result gets two correction prompts. `agent.try` returns the failure cause as data (SKILL.md:136, :160-187). `environment` runs the thread on a linked machine, and a `worktree` workspace works there (`WorkflowAgentLinks.ts:227-229`). This is the isolated remote worker that `delegate_task` lacks.
- **Questions.** `ask(name, { choices, kind, links })` answers show under **Needs you** on the Workflows page, through `t3 workflow questions` and through `t3_workflow questions/signal` (`workflowAgent.ts:612`, `docs/user/workflows.md` "Questions").
- **Queueing.** `within(pool, { limit })` takes places in a FIFO, server-wide pool, and `concurrency` caps a workflow's runs (`workflow.ts:747`, SKILL.md:221-254).
- **PRs and issues.** `pullRequests.wait(name, pr, { until: checks|merged|closed })` and `pullRequests.act(pr, "merge" | "update-branch" | …)` act on a PR (`forgeApi.ts:66-95`). `issues.list/read/comment/setState/create` work in the project's own tracker (`forgeApi.ts:24-50`).
- **Triggers.** It has `every` and `daily` schedules, webhooks, and `issues.opened` / `pullRequests.opened` per project (`triggers.ts:20-60`, `:166-190`).
- **Agent access.** The `t3_workflow` MCP tool can start, list (by status, tag or subject), read, signal, resume and cancel runs (`apps/server/src/mcp/toolkits/workflow/tools.ts:18-20`).
- **Limits.**
  - `t3_workflow start` passes only `workflow`, `input` and `idempotencyKey` (`apps/server/src/mcp/toolkits/workflow/handlers.ts:62-68`). It doesn't record the calling thread, set the subject, wake the caller on end or on a question, or tell the caller that `input` is all the run gets.
  - Runs advance only while the server that started them is online.
  - Agent-step threads are not auto-settled, because `isDelegatedAppThread` excludes `workflowStep`. The factory settles them itself (`factoryWorkflow.ts:195-198`, tick at `:1169-1200`).
  - No placement: `environment` must be named.
  - No dependency order between runs.
  - The surface is still Labs: it sits behind a ⌘K page, and mobile controls are an open Ideas discussion (#44182).

### 5. Scheduled tasks

- **What it does.** `schedule_task` (`orchestrator/tools.ts:170-175`, `apps/server/src/scheduledTasks/ScheduledTaskService.ts:271`) runs a single prompt on a schedule, once, or on a webhook (with filters, dedupe, coalescing and HMAC). It runs into a new thread each time or into one bound thread (`docs/user/project-settings.md` "Scheduled tasks and webhooks").
- **Limits.** One prompt, with no stages, no review and no lineage to the thread that scheduled it. It isn't a dispatcher. At most it is a trigger.

### 6. Issues panel and issue trackers

- **What it does.** `IssueService` serves the Issues panel, the issue MCP tools (`list_issues`, `create_issue`, `link_issue`, …) and the workflow `issues.*` calls. Forges (GitHub, GitLab, and others) provide issues, and standalone trackers plug in through `IssueTrackerHost` (`packages/source-control-core/src/server/IssueTrackerHost.ts:12`). Upstream ships Linear and Jira (`packages/issue-tracker-{linear,jira}`).
- **The `t3` tracker is fork-only.** `TaskTracker.make` is registered beside Linear and Jira (`apps/server/src/issue/IssueTrackerRegistry.ts:42`; `apps/server/src/factory/TaskTracker.ts:1-5`, "The factory's task store as a standalone issue tracker").
- **Limits.** A thread is linked to an issue only by hand or by an agent (`link_issue`, or a workflow `agent({ issue })`, which works locally only).

### 7. Load balancing

- **What it does.** `chooseLoadBalancedEnvironment` scores machines by weight × free CPU × free memory and skips stale samples (`packages/client-runtime/src/load-balancing.ts:4-40`). It is client-side, used for new threads in grouped projects (`apps/web/src/hooks/useLoadBalancedEnvironment.ts:70`), behind the `loadBalancingEnabled` and `loadBalancingWeights` settings (`packages/contracts/src/settings.ts:444-445`). `t3_environment_read` exposes machine load so an agent can choose (`mcp/toolkits/environment/tools.ts:69`).
- **Limits.** Nothing on the server picks a machine for a `delegate_task` or a workflow `agent`. The factory's `FactoryPlacement` reuses the same function (`apps/server/src/factory/FactoryPlacement.ts:2`, `:102`).

### 8. Settle and PR watching for children

Covered in 1, 2 and 4. Delegated children auto-settle and are refused PR watches, so the parent owns the PR. Workflow agent threads need `pullRequests.wait` in the body, or an agent that watches its own PR with `quiet`, and aren't auto-settled.

## Upstream, planned or proposed

All of these are on `pingdotgg/t3code`. They were read only, and nothing was posted there.

- **Ideas #43309**, "Workflow runs: surface thread-started runs like subagents". A run started from a thread becomes that thread's subagent: a chat card, the run's questions arriving in the thread, and the thread's sidebar bucket following the run. This is the closest match to the map's destination. It is open, with no replies.
- **Ideas #31920**: worktree isolation for remote `delegate_task`, with fork implementations in its comments.
- **Ideas #41966**: agent-driven multi-environment orchestration.
- **Ideas #44074**: a PR-sync trigger, run ownership in `runs()`, and subject-scoped supersession.
- **Ideas #43144**: "Autonomous mode".
- **Ideas #26694**: Pipelines.
- **Ideas #35590**: a thread's delegated work in the sidebar.
- **Open PRs:**
  - #43934: Custom Orchestration, with task kinds mapped to models and review commands, reusing `delegate_task`.
  - #28859: delegate to another local project.
  - #30249: recover remote delegated launches after a restart.
  - #36730: archive, restore and delete cascade to subagents.
  - #44774: hand a thread off to a linked environment.
  - #44721: readable workflow names and states.
- **Open issues:** #44100 (`t3_workflow start` ignores the MCP client's permission limit), #39013 (workflow review follow-ups).
- **Nothing upstream** has a task queue with dependency edges, a reviewer-then-merge pipeline, or automatic placement for workflows or delegates.

## The map's needs against what exists

| Need (map #179 destination)                                    | Existing piece                                                                                                       | Status                                                                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The context-holding thread writes the brief                    | `delegate_task.task`; `t3_workflow start` `input`; `agent({ brief })`                                                | **Covered**                                                                                                    |
| The tool reminds it that the brief is all the worker gets      | `delegate_task` description (`tools.ts:91`)                                                                          | **Partly**: `t3_workflow` says nothing of the sort                                                            |
| The worker points back to its source thread, across machines   | `lineage` / `delegatedFrom` for delegates; `workflowRun` from a step to its run; `subject: {threadId}` from a run    | **Partly**: nothing links a run to the thread that started it (#43309 proposes it)                             |
| The source thread is woken on a result or a question           | delegate completion wake and `DelegatedTaskQuestionReactor`                                                          | **Partly**: delegates only; workflow runs never wake their starter                                             |
| Durable across restarts                                        | Workflows (journaled); remote follower restarts                                                                      | **Covered** for workflows; remote delegate launch gap (#30249)                                                 |
| Queue and concurrency                                          | `within` pools and `concurrency`                                                                                     | **Covered**                                                                                                    |
| Order (dependencies between tasks)                             | none                                                                                                                 | **Missing** upstream (the factory has `factory_task_edges`)                                                    |
| Placement across machines                                      | `agent({ environment })`; `chooseLoadBalancedEnvironment`                                                            | **Partly**: the mechanism exists, nothing picks automatically on the server                                    |
| An isolated worktree per worker, also remote                   | `agent({ workspace: worktree, environment })`                                                                        | **Covered** in workflows; **missing** for remote `delegate_task` (#31920)                                      |
| Review by a different agent, then retry                        | `agent` / `agent.try`, `invoke`                                                                                      | **Partly**: the primitives exist, the policy is the factory's own                                              |
| PR checks wait and merge                                       | `pullRequests.wait` / `pullRequests.act`                                                                             | **Covered**                                                                                                    |
| Human questions ("Needs you")                                  | `ask` and the Workflows Needs you page                                                                               | **Covered** (but not shown in the source thread)                                                               |
| Settle workers when done                                       | delegated-thread auto-settle                                                                                         | **Partly**: workflow-step threads aren't settled (the factory does it)                                         |
| Work visible as issues                                         | `IssueService` and the Issues panel; `issues.*`                                                                      | **Covered** for real trackers; the `t3` tracker is fork-only                                                   |
| Other projects (empyrionIncremental, criei, distilo-analytics) | `agent({ project })` takes any project; local cross-project delegate in #28859                                       | **Covered** in workflows                                                                                       |

## Where the fork's factory duplicates something that exists

1. **Task store versus a run and its tracker issue.** `factory_tasks`, `factory_task_entries` and `factory_task_edges` (`apps/server/src/factory/factorySchema.ts`, `FactoryTasks.ts:31-57`) duplicate what one workflow run per brief already holds: its state, history, title, tags, subject and Needs you. Where the task needs to show in a tracker, they also duplicate the project's tracker through `issues.*`. Only the dependency edges have no equivalent.
2. **The `t3` tracker and `TrackerMirror`.** A second issue tracker (`TaskTracker.ts`), plus a three-way sync of tasks, states and links into GitHub (`TrackerMirror.ts:43`, `:313-316`). That is two sources of truth for what `IssueService` already serves from GitHub directly.
3. **Intake polling versus triggers.** `intake/externalIssues.ts` polls the tracker for new issues, which duplicates `issues.opened` (`triggers.ts:166-190`). The intake framework (`IntakeSource.ts`, run by the one-minute tick) is a home-made trigger loop. The CI-on-main, PostHog and feedback sources fit `every()` or webhook triggers. Their sources are new, but the plumbing isn't.
4. **Source-thread plumbing versus lineage.** `FactorySources` derives a task's source thread from `author: { kind: "agent", threadId, environmentId }` (`taskModel.ts`, `FactorySources.ts`, `packages/contracts/src/factory.ts:77-122`), and the right-panel `ThreadFactorySection` shows it. That is a parallel version of `subject: { threadId }` plus the `delegatedFrom` and `remoteChild` pattern. #43309 proposes it as a core feature.
5. **Placement.** `FactoryPlacement` reuses `chooseLoadBalancedEnvironment` and adds project and provider filters. It is thin and reasonable, but it is the server-side picker that upstream lacks for workflows and delegates generally, so it fits better as a shared helper than as factory code.
6. **Settle and orphan sweeps.** The tick's `unsettled` and `orphans` loops (`factoryWorkflow.ts:195-198`, `:1169-1200`) do for workflow-step threads what `ThreadSettlementService` does for delegated threads. That fills a gap, but in the wrong layer: it would belong in the settlement rule (treat `workflowStep` like `isDelegatedAppThread` once its run is done).

What the factory has that nothing upstream has:

- the build, review and merge pipeline policy (worker report, reviewer, retries, budgets, approve-to-build);
- the dependency order between tasks;
- the main-checks rule (#177).

All three are workflow code on top of the engine, which is the right layer.
