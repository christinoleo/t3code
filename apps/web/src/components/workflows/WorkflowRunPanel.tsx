import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  workflowReferenceIssue,
  workflowReferencePullRequest,
  workflowReferenceThreadId,
} from "@t3tools/client-runtime/workflows";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { Maximize2Icon } from "lucide-react";

import { useOpenLink } from "../../browser/useOpenLink";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { WorkflowRunFeed, type WorkflowThreadTarget } from "./WorkflowRunFeed";
import type { WorkflowPaneTab } from "./workflowPane.logic";
import { WorkflowsEmpty } from "./WorkflowRunsView";

export function WorkflowRunPanel({
  panelRef,
  environmentId,
  runId,
}: {
  readonly panelRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const openLink = useOpenLink(panelRef);
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const openPage = (pane?: WorkflowPaneTab) =>
    void navigate({
      to: "/workflows",
      search: { env: environmentId, run: runId, ...(pane === undefined ? {} : { pane: [pane] }) },
    });
  const openThread = (thread: WorkflowThreadTarget) => {
    const panelHasThreadTabFor = (thread.environmentId ?? environmentId) === panelRef.environmentId;
    if (!panelHasThreadTabFor) {
      openPage({
        thread: thread.threadId,
        ...(thread.environmentId === null ? {} : { env: thread.environmentId }),
      });
      return;
    }
    useRightPanelStore.getState().openThread(panelRef, ThreadId.make(thread.threadId));
  };

  if (live.error) {
    return <WorkflowsEmpty title={gt("Could not load workflow runs")} description={live.error} />;
  }
  const snapshot = live.data;
  if (!snapshot) {
    return (
      <p className="p-4 text-xs text-muted-foreground" role="status">
        <T>Loading workflow runs…</T>
      </p>
    );
  }
  const all = allWorkflowRunNodes(
    groupWorkflowRuns(snapshot.workflows, snapshot.runs, snapshot.questions),
  );
  const node = all.find((candidate) => candidate.run.runId === runId) ?? null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-end border-b border-border px-1">
        <Button
          size="xs"
          variant="ghost"
          render={<Link to="/workflows" search={{ env: environmentId, run: runId }} />}
        >
          <Maximize2Icon aria-hidden />
          <T>Open in Workflows</T>
        </Button>
      </div>
      {node === null ? (
        <WorkflowsEmpty
          title={gt("This run is not here")}
          description={gt("This environment has no run with that link.")}
        />
      ) : (
        <ScrollArea className="@container/feed min-h-0 min-w-0 flex-1">
          <WorkflowRunFeed
            key={node.run.runId}
            environmentId={environmentId}
            node={node}
            parent={
              all.find((candidate) => candidate.run.runId === node.run.parentRunId)?.run ?? null
            }
            shownTab={null}
            onSelect={(next) => {
              const run = all.find((candidate) => candidate.run.runId === next)?.run;
              if (run === undefined) {
                void navigate({ to: "/workflows", search: { env: environmentId } });
                return;
              }
              useRightPanelStore.getState().openWorkflowRun(panelRef, {
                environmentId,
                runId: run.runId,
                openedTitle: run.title,
              });
            }}
            onOpenThread={openThread}
            onOpenReference={(reference) => {
              const threadId = workflowReferenceThreadId(reference);
              if (threadId !== null) return openThread({ threadId, environmentId: null });
              const panels = useRightPanelStore.getState();
              const shared = {
                environmentId,
                ...(reference.url === null ? {} : { url: reference.url }),
              };
              const issue = workflowReferenceIssue(reference);
              if (issue !== null) {
                const { host, ...rest } = issue;
                return panels.openIssue(panelRef, {
                  ...shared,
                  ...rest,
                  ...(host === undefined ? {} : { host }),
                });
              }
              const pullRequest = workflowReferencePullRequest(reference);
              if (pullRequest !== null) {
                return panels.openPullRequest(panelRef, {
                  ...shared,
                  projectId: pullRequest.projectId,
                  repository: pullRequest.repository,
                  number: pullRequest.number,
                  ...(pullRequest.host === undefined ? {} : { host: pullRequest.host }),
                });
              }
              if (reference.url !== null) void openLink(reference.url).catch(console.error);
              else openPage({ kind: reference.kind, key: reference.key });
            }}
          />
        </ScrollArea>
      )}
    </div>
  );
}
