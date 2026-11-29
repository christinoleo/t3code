import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type {
  EnvironmentId,
  FactorySourceTask,
  FactoryWorker,
  ScopedThreadRef,
  TaskState,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { BotIcon } from "lucide-react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { openSideThread } from "../../lib/sideChatPane";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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

export function ThreadFactorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const source = useFactorySourceThread(props.environmentId, props.threadId);
  if (source === null) return null;
  const panelRef = scopeThreadRef(props.environmentId, props.threadId);
  return (
    <ThreadDetailsSection
      headingId="thread-details-factory-heading"
      title={gt("Factory", { $context: "thread details section: work this thread filed" })}
      data-thread-factory-panel
    >
      <ul className="m-0 max-h-[min(28rem,55dvh)] list-none overflow-y-auto p-0">
        {source.tasks.map((task) => (
          <FactoryTaskRow key={task.key} task={task} panelRef={panelRef} />
        ))}
      </ul>
    </ThreadDetailsSection>
  );
}

function FactoryTaskRow(props: {
  readonly task: FactorySourceTask;
  readonly panelRef: ScopedThreadRef;
}) {
  const m = useMessages();
  const { task } = props;
  const needsYou = task.state === "needs-you";
  return (
    <li className="py-0.5">
      <div className="flex h-7 min-w-0 items-center gap-2 px-2.5 text-sm">
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{task.key}</span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">{task.title}</span>
        <span
          className={
            needsYou
              ? "shrink-0 rounded-sm bg-warning-surface px-1 text-2xs font-medium text-warning-foreground"
              : "shrink-0 text-2xs text-muted-foreground"
          }
        >
          {m(STATE_WORDS[task.state])}
        </span>
      </div>
      {task.workers.length === 0 ? null : (
        <ul className="m-0 list-none ps-4 pe-0">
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
