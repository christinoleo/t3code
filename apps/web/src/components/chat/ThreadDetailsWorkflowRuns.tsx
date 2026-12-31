import { useAtomValue } from "@effect/atom-react";
import type { WorkflowRunAboutRow } from "@t3tools/client-runtime/state/server";
import { workflowRunNow } from "@t3tools/client-runtime/workflows";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { serverEnvironment } from "~/state/server";
import { textDirection } from "~/textDirection";
import { setThreadDetailsExpanded, useThreadDetailsExpanded } from "~/threadDetailsExpandedStore";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { WorkflowChip, WorkflowStateWord } from "../workflows/WorkflowRunFeed";
import { ThreadDetailsControl, ThreadDetailsMoreButton } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

function WorkflowRunRow({ row: { environmentId, node } }: { readonly row: WorkflowRunAboutRow }) {
  const m = useMessages();
  const { title } = node.run;
  return (
    <li>
      <SharedTooltipTrigger
        render={
          <ThreadDetailsControl
            render={<Link to="/workflows" search={{ env: environmentId, run: node.run.runId }} />}
          />
        }
        label={
          <>
            <p className="font-medium" dir={textDirection(title)}>
              {title}
            </p>
            <p className="text-muted-foreground">{workflowRunNow(node, m)}</p>
          </>
        }
        side="left"
      >
        <WorkflowChip name={node.run.workflow} />
        <span className="min-w-0 flex-1 truncate" dir={textDirection(title)}>
          {title}
        </span>
        <WorkflowStateWord node={node} />
      </SharedTooltipTrigger>
    </li>
  );
}

/** Runs still going or waiting on a person stay in view; ended ones fold away. */
export function ThreadDetailsWorkflowRuns({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const expanded = useThreadDetailsExpanded(threadRef, "workflowRuns");
  const rows = useAtomValue(
    serverEnvironment.workflowRunsAboutEverywhere({
      environmentIds: useWorkflowEnvironmentIds(),
      input: { subject: threadRef.threadId },
    }),
  );
  if (rows.length === 0) return null;

  const open = rows.filter(({ node }) => node.run.endedAt === null || node.questions.length > 0);
  const pinned =
    open.length > 0
      ? open
      : [rows.reduce((a, b) => (b.node.run.startedAt > a.node.run.startedAt ? b : a))];
  const folded = rows.filter((row) => !pinned.includes(row));

  return (
    <ThreadDetailsSection
      headingId="thread-details-workflow-runs-heading"
      title={gt`Workflow runs`}
    >
      <ul
        data-thread-details-workflow-runs
        className="m-0 max-h-[13.5rem] list-none overflow-y-auto p-0"
      >
        {(expanded ? [...pinned, ...folded] : pinned).map((row) => (
          <WorkflowRunRow key={`${row.environmentId}:${row.node.run.runId}`} row={row} />
        ))}
      </ul>
      {folded.length > 0 ? (
        <ThreadDetailsMoreButton
          expanded={expanded}
          remaining={folded.length}
          onToggle={() => setThreadDetailsExpanded(threadRef, "workflowRuns", !expanded)}
        />
      ) : null}
    </ThreadDetailsSection>
  );
}
