# Issue tracker: T3's task store

Work for this repo lives as tasks in T3's own task store, the `t3` tracker that the factory runs. GitHub issues are not the record: never file work with `gh issue create`.

## Conventions

- **Create a task:** `create_issue` on this project, without a `scope`: T3's task store is its first tracker. File from the thread that holds the conversation. That thread becomes the task's source: the task shows among its linked issues once the factory picks it up, and its workers are its subagents.
- **Body:** the agent that picks the task up gets its body and nothing else. Use `to-tickets`' T3 task template: Why (the user's words quoted verbatim, then the reason), What the user sees when it's done, Done means (Given/When/Then in the real flow), Known so far (marked as guesses).
- **Blocking and parent:** `relations.blockedBy` and `relations.parent` on the create itself. A Ready task with no open blocker is taken within a minute, so never add edges in a second pass.
- **Kind:** a `kind/<type>` label. Build tasks need none (`kind/build` is the default); a task only a person can do is `kind/task`; a wayfinder map is `kind/map`.
- **UI:** a build task that changes what a user sees or does in a client (web, desktop, mobile) also gets the `ui` label. Once it merges, the factory has an agent drive the merged branch in a real client and check its Done means, and files a fix task for a check that fails. Epics get this check without the label.
- **Read, list, comment, change state:** `read_issue`, `list_issues`, `comment_on_issue`, `set_issue_state`. A task's key reads as `T3-<n>`.
- **Answering Needs you:** in T3, on the task. The factory posts no question on a mirrored GitHub issue.
