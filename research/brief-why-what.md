# What a brief needs so the worker knows the why and the what

Research for [#190](https://github.com/christinoleo/t3code/issues/190), on map [#179](https://github.com/christinoleo/t3code/issues/179). Written 2026-11-29.

## Question

When an agent writes a brief or ticket for another agent, it captures the *how* (mechanism, files, code) and drops the *why* (Leo's intent and reason) and part of the *what* (what Leo wants to see). The worker then builds the wrong thing, correctly. What causes this, what must a brief contain, and what cheap writing-time reminder makes the writer include it?

## Answer

1. **Root causes.** The writer knows the why, so it doesn't feel worth writing down (the curse of knowledge). By writing time the writer's context is full of the code it just read, so it rewrites Leo's goal as the mechanism it found, and that mechanism carries an unchecked guess about how Leo works. The worker reads literally and builds the smallest thing that satisfies the text, and the acceptance criteria were met in a setup Leo doesn't have. Nothing at writing time reminds the writer that the reader has only this text: `create_issue` says "File an issue in a project's tracker.", while `delegate_task` says "Start one child agent with only `task`. No parent history."
2. **Minimum brief, why first.** (1) **Why**: Leo's words verbatim, plus the reason. (2) **What Leo sees when it's done**: the observable result, starting from how Leo actually works. (3) **Done means**: Given/When/Then checks run in that real flow, with seeded data named as not proof. (4) **Known so far, optional**: pointers to code and the constraints, clearly marked as the writer's guess and open to change. Nothing else is required.
3. **The writing-time check.** One sentence in the description of each tool that hands off work (`create_issue` and the factory-run tool to come), in the same form as the `delegate_task` sentence: the worker gets only this text, so start with Leo's words and what he will see, in the setup he really uses. Change the `to-tickets` issue template to match (a `Why` slot above `What to build`). No validator, no LLM cold-read gate.

## Evidence in this repo

- **#151 → #153.** Leo asked for something he would see: "I click in one session and I can look at the right and see all the workers that were spun off this thing I was working on". The ticket's first bullet turned that into a mechanism: "a factory task's `author` is `{ kind: "agent", threadId }`". That was only true for tasks filed through MCP. Leo's projects file their work on GitHub, where that author is never set, so the feature never worked for him. The ticket body has no why, and nothing in it says how Leo files work.
- **The acceptance criteria were outcome-shaped but had no setup.** "Opening the thread that created an epic shows the epic's tasks…" never says where that epic came from. #153's proof seeded "an epic filed by thread A" directly into the database and passed. The criteria didn't fail with fake data, because they never named the real starting state.
- **The templates have no slot for the why.** `to-tickets`' issue template is `Parent / What to build / Acceptance criteria / Blocked by` (`workflow/skills/mattpocock/factory/to-tickets/SKILL.md`). `What to build` asks for "the user's perspective", but nothing asks for the user's words or reason. The same file says to avoid file paths, and #151 is full of them anyway: a rule buried in the body loses to what the writer just read.
- **The factory passes the ticket body through as-is.** `briefFor` in `apps/server/src/factory/factoryWorkflow.ts` is the skill line, the facts, `# title` + body, and the project instructions. Whatever the ticket leaves out, the worker never gets.
- **What the writer sees at writing time.** `create_issue`: "File an issue in a project's tracker." (`apps/server/src/mcp/toolkits/issues/tools.ts`). `delegate_task`: "Start one child agent with only `task`. No parent history." (`apps/server/src/mcp/toolkits/orchestrator/tools.ts`). Claude Code's own `Agent` tool goes further: "brief it like the peer it is: state the goal and what you have already ruled out … That brief is the only context it will have". The tools whose descriptions name the reader's isolation produce better briefs, which matches Leo's observation.

## Root causes, with sources

### 1. The curse of knowledge: the writer can't un-know the why

People who know something fail to judge what someone without that knowledge will understand. Camerer, Loewenstein & Weber, "The Curse of Knowledge in Economic Settings" (*J. Political Economy* 97(5), 1989): better-informed agents cannot reproduce what less-informed agents would judge, even when they are paid to. Market pressure only halved the bias ([CMU PDF](https://www.cmu.edu/dietrich/sds/docs/loewenstein/CurseknowledgeEconSet.pdf), [RePEc](https://econpapers.repec.org/RePEc:ucp:jpolec:v:97:y:1989:i:5:p:1232-54)). Nickerson, "How we know—and sometimes misjudge—what others know: Imputing one's own knowledge to others" (*Psychological Bulletin* 125(6), 1999) reviews the same effect, in which people use their own knowledge as the default model of other people's. This is from the citation; the paper itself wasn't fetched. Newton's 1990 Stanford tapping study is the popular illustration: tappers predicted listeners would name the song about 50% of the time, and listeners managed about 2.5%. That figure comes from secondary accounts ([summary](https://concepts.dsebastien.net/concept/tappers-and-listeners/), Heath & Heath, *Made to Stick*); the dissertation wasn't found.

An agent writing a ticket after a long conversation is the tapper. Leo's intent is the tune it can hear. The why is exactly what it knows best, so it is what it leaves out. The writer can't see the gap by rereading, because rereading brings back the context the reader doesn't have.

### 2. The mechanism replaces the outcome

Leo's goal and the writer's reading of the code are both in context, and the code is the most recent and the most concrete. So the writer restates the goal as the mechanism ("author is agent"). The mechanism carries a guess about the world ("work is filed through MCP") that nobody checked against how Leo works. Requirements practice has a name for each part of the fix:

- **The why goes in the requirement.** Cohn's template ends with "so that [reason or benefit]" ([Mountain Goat Software](https://www.mountaingoatsoftware.com/agile/user-stories)). Jobs-to-be-done frames a requirement as the progress a person wants in a particular circumstance (Christensen et al., [HBR 2016](https://hbr.org/2016/09/know-your-customers-jobs-to-be-done); that passage wasn't in the fetched text). The circumstance ("my projects file on GitHub") is the part #151 lost.
- **A card is a token for a conversation.** Jeffries: "The card is a token representing the requirement", and the requirement itself lives in the conversation and the confirmation ([Card, Conversation, Confirmation](https://www.ronjeffries.com/xprog/articles/expcardconversationconfirmation/)). Cohn: the story sentence "is a reminder to have a conversation". A human developer can go and ask. A factory worker can't, so the brief has to carry the conversation. Leo's own words are the cheapest form of it.
- **Anthropic's guidance says the same about prompts:** "Providing context or motivation behind your instructions, such as explaining to Claude why such behavior is important" helps, because "Claude can generalize from the explanation" ([Be clear and direct](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct)). A worker that knows *why* can see that GitHub-filed work also has to show up. A worker given only "author = agent" can't.

### 3. The worker builds the literal text, and acceptance criteria without a setup accept fake data

- Anthropic: "Claude tends to read a request conservatively and build the smallest thing that satisfies it, since it can't see how much you were hoping for" ([Claude Code best practices](https://code.claude.com/docs/en/best-practices)). #153 is a faithful build of #151's text.
- North: "A story's behaviour is simply its acceptance criteria", written as "Given some initial context (the givens), When an event occurs, Then ensure some outcomes" ([Introducing BDD](https://dannorth.net/blog/introducing-bdd/)). #151's criteria had a When and a Then but no Given. The worker supplied the easiest one, seeded rows. With "Given a project whose tickets are filed on GitHub", the seeded proof would have been visibly off-target.
- Production agent vendors all ask for runnable success criteria. Devin: "Don't leave verification steps implicit or undefined" and "Avoid vague success criteria" ([Instructing Devin](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively), [good vs bad](https://docs.devin.ai/essential-guidelines/good-vs-bad-instructions)). Copilot coding agent: "A clear description of the problem to be solved" and "Complete acceptance criteria on what a good solution looks like" ([GitHub Docs](https://docs.github.com/en/copilot/tutorials/coding-agent/get-the-best-results)). Codex: a good prompt "names the behavior you want, points to the relevant code or reproduction steps … preserves important constraints, and says how to verify the change", and the repro steps "matter more than a high-level description" ([Codex prompting](https://learn.chatgpt.com/docs/prompting)). Factory.ai publishes no task-writing checklist; its quickstart only says "ask for one small, verifiable change" ([docs.factory.com](https://docs.factory.com/docs/factory-app/quickstart)). The vendors' lists put the problem first, which is the *what*. None of them asks for the user's verbatim words. That gap matters more here, where the brief writer is an agent paraphrasing a person.

### 4. No reminder at writing time that the reader has only this text

Anthropic's test for prompts: "Show your prompt to a colleague with minimal context on the task and ask them to follow it. If they'd be confused, Claude will be too" ([Be clear and direct](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct)). Its multi-agent post found that short lead-agent instructions "often were vague enough that subagents misinterpreted the task", and that "Each subagent needs an objective, an output format, guidance on the tools and sources to use, and clear task boundaries" ([multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)). The fix there was in the lead's prompt, the text the writer reads while writing. That is where `delegate_task` puts its one sentence, and where `create_issue` has none. Tickets also read as notes-to-self (map #179's Notes) because the tool frames them as tracker entries, not as the whole of someone's context.

## Minimum brief (why first)

```
## Why
Leo's words, verbatim, with the date or the thread. Then one line on the reason, the problem in his work this solves.

## What Leo sees when it's done
The observable result in the product, starting from how Leo actually works (which tracker, which machine, which surface).

## Done means
- Given <the real starting state Leo has>, when <he does X>, then <he sees Y>.
- Proof runs this flow for real. Seeded or fake data is not proof.

## Known so far (optional, may be wrong)
Code pointers, constraints, decisions already made. These are the writer's reading, not the spec.
```

Why each one earns its place: **Why** carries the conversation the worker can't have, and verbatim words survive the writer's paraphrase (causes 1 and 2). **What Leo sees** is the *what*, stated as an outcome, with the circumstance included (JTBD). **Done means** gives the criteria a real Given, which rules out a seeded proof (cause 3). **Known so far** keeps the *how* the writer found useful, labelled so the worker can overrule it instead of building it as the spec. These map onto Anthropic's subagent list: objective = Why + What, output and boundaries = Done means, tools and sources = Known so far.

## The writing-time check (no machinery)

The `delegate_task` evidence shows that one sentence, read at the moment of writing, does the work. So:

1. **Tool descriptions.** Add a sentence to every tool that hands off work for another agent: `create_issue` today, the factory-run tool in the new design. For example: "The worker gets only this body. Start with Leo's words and what he will see, in the setup he really uses; mark code pointers as your guess." Model-facing text, so per AGENTS.md it gets an eval case (written, not run, per the fork rules).
2. **Template.** In `to-tickets` (and wherever else a brief is written), put a `Why` section above `What to build` and a Given in the acceptance criteria. Headings are a prompt the writer fills in. They aren't checked by anything.
3. **Optional self-check, in the writer's own turn:** "Would a worker who never saw this conversation build what Leo described, and prove it the way he works?" This is Anthropic's colleague test, run by the writer, so it costs no extra agent.

Left out on purpose: a validator that rejects briefs without the sections, and an LLM cold-read gate before dispatch. Both are machinery the evidence doesn't call for, and #179 lists the cold-read gate as an open question. Try the reminder first. Add a gate only if briefs still come out how-first after the sentence and the template are in.
