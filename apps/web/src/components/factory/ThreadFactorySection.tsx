import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import {
  type EnvironmentId,
  type FactorySourceTask,
  type FactoryWorker,
  type ScopedThreadRef,
  TASK_STATES,
  type TaskState,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { BotIcon } from "lucide-react";
import { useState } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { openSideThread } from "../../lib/sideChatPane";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { useWorkflowThreadOpen } from "../workflows/useWorkflowThreadOpen";
import { useFactorySourceThread } from "./factorySources";

const STATE_WORDS = {
  ready: msg("Ready", { $context: "factory task state" }),
  building: msg("Building", { $context: "factory task state" }),
  reviewing: msg("Reviewing", { $context: "factory task state" }),
  "needs-you": msg("Needs you", { $context: "factory task state" }),
  done: msg("Done", { $context: "factory task state" }),
  dropped: msg("Dropped", { $context: "factory task state" }),
} satisfies Record<TaskState, string>;
const IN_SESSION = msg("In session", {
  $context: "factory task state: Leo works it in its thread",
});

export function ThreadFactorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const [doneExpanded, setDoneExpanded] = useState(false);
  const source = useFactorySourceThread(props.environmentId, props.threadId);
  if (source === null) return null;
  const panelRef = scopeThreadRef(props.environmentId, props.threadId);
  const open = source.tasks.filter((task) => TASK_STATES[task.state].category === "open");
  const finished = source.tasks.filter((task) => TASK_STATES[task.state].category === "closed");
  const doneLabel = gt("Done", { $context: "factory section: group of finished tasks" });
  return (
    <ThreadDetailsSection
      headingId="thread-details-factory-heading"
      title={gt("Factory", { $context: "thread details section: work this thread filed" })}
      data-thread-factory-panel
    >
      <div className="max-h-[min(28rem,55dvh)] overflow-y-auto">
        <ul className="m-0 list-none p-0">
          {open.map((task) => (
            <FactoryTaskRow key={task.key} task={task} panelRef={panelRef} />
          ))}
        </ul>
        {finished.length === 0 ? null : (
          <>
            <CollapsibleSectionHeader
              variant="panel"
              expanded={doneExpanded}
              aria-label={
                doneExpanded
                  ? gt("Collapse {label}", { label: doneLabel })
                  : gt("Expand {label}", { label: doneLabel })
              }
              onClick={() => setDoneExpanded((value) => !value)}
              accessory={
                <span className="shrink-0 text-2xs font-normal tabular-nums">
                  {finished.length}
                </span>
              }
            >
              {doneLabel}
            </CollapsibleSectionHeader>
            {doneExpanded ? (
              <ul className="m-0 list-none p-0">
                {finished.map((task) => (
                  <FactoryTaskRow key={task.key} task={task} panelRef={panelRef} />
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>
    </ThreadDetailsSection>
  );
}

function FactoryTaskRow(props: {
  readonly task: FactorySourceTask;
  readonly panelRef: ScopedThreadRef;
}) {
  const m = useMessages();
  const gt = useGT();
  const { task } = props;
  const needsYou = task.state === "needs-you";
  return (
    <li className="py-0.5">
      <div className="flex min-h-7 min-w-0 items-baseline gap-2 px-2.5 py-1 text-sm">
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{task.key}</span>
        <span className="min-w-0 flex-1 font-medium wrap-break-word text-foreground/85">
          {task.title}
        </span>
        <span
          className={
            needsYou
              ? "shrink-0 rounded-sm bg-warning-surface px-1 text-2xs font-medium text-warning-foreground"
              : "shrink-0 text-2xs text-muted-foreground"
          }
        >
          {m(task.inSession ? IN_SESSION : STATE_WORDS[task.state])}
        </span>
      </div>
      {task.workers.length === 0 && task.pullRequest === undefined ? null : (
        <ul className="m-0 list-none ps-4 pe-0">
          {task.pullRequest === undefined ? null : (
            <li className="flex h-8 items-center rounded-lg">
              <ThreadDetailsControl
                size="sm"
                variant="ghost"
                part="row"
                render={<a href={task.pullRequest} target="_blank" rel="noopener noreferrer" />}
              >
                <PullRequestGlyph.pullRequest
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate text-left text-sm text-foreground/85">
                  {gt("Pull request")}
                </span>
                <span className="max-w-1/2 shrink-0 truncate text-2xs text-muted-foreground">
                  {pullRequestNumber(task.pullRequest)}
                </span>
              </ThreadDetailsControl>
            </li>
          )}
          {task.workers.map((worker) => (
            <FactoryWorkerRow
              key={`${worker.environmentId}:${worker.threadId}`}
              worker={worker}
              panelRef={props.panelRef}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

const pullRequestNumber = (url: string) => {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return number === undefined ? null : `#${number}`;
};

function FactoryWorkerRow(props: {
  readonly worker: FactoryWorker;
  readonly panelRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const { worker, panelRef } = props;
  const here = worker.environmentId === panelRef.environmentId;
  const reach = useWorkflowThreadOpen(panelRef.environmentId, worker.environmentId);
  const label = reach.label ?? gt("another machine");
  const linked = useLinkedThreadOpener(
    panelRef,
    here || reach.open === "unavailable"
      ? undefined
      : { environmentId: worker.environmentId, threadId: worker.threadId, label },
    worker.step,
  );
  const openHere = (intent: SideThreadOpenIntent) =>
    openSideThread({
      threadRef: scopeThreadRef(worker.environmentId, worker.threadId),
      panelRef,
      intent,
      navigate: (threadRef) =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        }),
    });
  const openProps = here
    ? trigger(openHere)
    : linked
      ? trigger(linked.open, { panel: linked.mode === "linked" })
      : {};
  return (
    <li className="flex h-8 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              aria-disabled={(!here && linked === null) || undefined}
              {...openProps}
            />
          }
        >
          {worker.running ? (
            <Spinner aria-hidden size="xs" />
          ) : (
            <BotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-left text-sm text-foreground/85">
            {worker.step}
          </span>
          <span className="max-w-1/2 shrink-0 truncate text-2xs text-muted-foreground">
            <T>
              on <Var>{label}</Var>
            </T>
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          {!here && linked === null
            ? gt("This client cannot reach {label}.", { label })
            : gt("Open the worker's thread")}
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}
