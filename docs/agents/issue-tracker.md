# Issue tracker: T3's task store

Work for this repo lives as tasks in T3's own task store, the `t3` tracker that the factory runs. GitHub issues are not the record: never file work with `gh issue create`.

## Conventions

- **Create a task:** `create_issue` on this project, without a `scope`: T3's task store is its first tracker. File from the thread that holds the conversation. That thread is linked to the task, so the task shows in its issues.
- **Body:** the agent that picks the task up gets its body and nothing else. Use `to-tickets`' T3 task template: Why (the user's words quoted verbatim, then the reason), What the user sees when it's done, Done means (Given/When/Then in the real flow), Known so far (marked as guesses).
- **Blocking and parent:** `relations.blockedBy` and `relations.parent` on the create itself. With the factory on, a Ready build task with no open blocker starts as soon as it is filed, so never add edges in a second pass.
- **Kind:** a `kind/<type>` label. Build tasks need none (`kind/build` is the default), and only build tasks are run by the factory; a task only a person can do is `kind/task`; a wayfinder map is `kind/map`.
- **Read, list, comment, change state:** `read_issue`, `list_issues`, `comment_on_issue`, `set_issue_state`. A task's key reads as `T3-<n>`.
- **Questions:** a factory agent asks Leo with the ask tool in its own chat. The task itself carries no questions.
