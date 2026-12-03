import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  readWorkflowQuestion,
  type WorkflowRunNode,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, ScopedThreadRef, WorkflowRunsAboutInput } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { HistoryIcon } from "lucide-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { ThreadLineageGroup } from "../chat/ThreadLineageGroup";
import { useWorkflowEnvironmentIds } from "./useWorkflowEnvironmentIds";
import { WorkflowChip, WorkflowStateWord } from "./WorkflowRunFeed";

export function WorkflowRunsAbout({
  environmentId,
  item,
  panelRef,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: WorkflowRunsAboutInput;
  readonly panelRef: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const about = useEnvironmentQuery(
    enabled ? serverEnvironment.workflowRunsAbout({ environmentId, input: item }) : null,
  );
  if (!about.data || about.data.runs.length === 0) return null;
  const nodes = allWorkflowRunNodes(groupWorkflowRuns([], about.data.runs, about.data.questions));
  const live = nodes.filter((node) => node.run.endedAt === null);
  const active = [
    ...live.filter((node) => node.questions.length > 0),
    ...live.filter((node) => node.questions.length === 0),
  ];
  const previous = nodes.filter((node) => node.run.endedAt !== null);
  const previousRunsRowNamesSection = active.length === 0;
  const renderRows = (rows: ReadonlyArray<WorkflowRunNode>) =>
    rows.map((node) => (
      <WorkflowRunRow key={node.run.runId} {...{ environmentId, node, panelRef }} />
    ));
  return (
    <ThreadDetailsSection
      headingId="thread-details-workflow-runs-heading"
      title={gt("Workflow runs")}
      showHeading={!previousRunsRowNamesSection}
    >
      <ThreadLineageGroup
        label={null}
        rows={active}
        expanded
        failedCount={0}
        listLabel={gt("Workflow runs")}
      >
        {renderRows}
      </ThreadLineageGroup>
      <ThreadLineageGroup
        label={gt("Previous runs")}
        rows={previous}
        expanded={false}
        failedCount={previous.filter((node) => node.run.status === "stopped").length}
        icon={HistoryIcon}
        listLabel={gt("Previous runs")}
      >
        {renderRows}
      </ThreadLineageGroup>
    </ThreadDetailsSection>
  );
}

function WorkflowRunRow({
  environmentId,
  node,
  panelRef,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly panelRef: ScopedThreadRef | null | undefined;
}) {
  const question = node.questions[0];
  const content = (
    <>
      <WorkflowChip name={node.run.workflow} />
      <span className="min-w-0 flex-1 truncate text-left text-sm font-medium leading-4 text-foreground/85">
        {node.run.title}
      </span>
      {question === undefined ? null : (
        <span className="min-w-0 max-w-1/2 truncate text-2xs font-normal text-muted-foreground">
          {readWorkflowQuestion(question).title}
        </span>
      )}
      <WorkflowStateWord node={node} />
    </>
  );
  return (
    <li className="group relative flex h-8 items-center rounded-lg">
      {panelRef ? (
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          onClick={() =>
            useRightPanelStore.getState().openWorkflowRun(panelRef, {
              environmentId,
              runId: node.run.runId,
              openedTitle: node.run.title,
            })
          }
        >
          {content}
        </ThreadDetailsControl>
      ) : (
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          render={<Link to="/workflows" search={{ env: environmentId, run: node.run.runId }} />}
        >
          {content}
        </ThreadDetailsControl>
      )}
    </li>
  );
}
