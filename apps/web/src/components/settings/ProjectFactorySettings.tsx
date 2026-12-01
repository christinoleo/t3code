// Fork-only: the software factory's per-project settings (christinoleo/t3code#85).
import {
  factoryProjectSettingsOf,
  factorySettingsPatch,
  type FactoryBudgets,
  type FactoryProjectSettingsPatch,
  IssueTrackerKind,
  type ProjectId,
  type PullRequestMergeMethod,
  TASK_TRACKER_KIND,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { msg, useGT, useMessages } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { AdvancedSettings } from "./AdvancedSettings";
import { resolveDefaultModelSettingsPresentation } from "./ProjectDefaultsSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";

const MERGE_METHODS = {
  squash: msg("Squash"),
  merge: msg("Merge commit"),
  rebase: msg("Rebase"),
  "fast-forward": msg("Fast-forward"),
} satisfies Record<PullRequestMergeMethod, string>;

const BUDGETS = {
  fixRounds: {
    title: msg("Fix rounds"),
    description: msg(
      "Times a review sends the builder back to fix, before the run asks Retry or Drop.",
    ),
  },
  infraRetries: {
    title: msg("Free retries"),
    description: msg("Turns that died, or git and host hiccups, retried on the same thread."),
  },
  buildTimeoutMinutes: {
    title: msg("Build time"),
    description: msg("Minutes a build may work. Time spent waiting on your answer doesn't count."),
  },
  reviewTimeoutMinutes: {
    title: msg("Review time"),
    description: msg("Minutes a review may work. Time spent waiting on your answer doesn't count."),
  },
  checksTimeoutMinutes: {
    title: msg("Checks time"),
    description: msg("Minutes the pull request's CI checks may take."),
  },
} satisfies Record<keyof FactoryBudgets, { title: string; description: string }>;

/** One block per checkout: each environment runs its own copy of the project's factory. */
export function ProjectFactorySettings({
  members,
}: {
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const { environments } = useEnvironments();
  const checkouts = members.filter(
    (member) =>
      !member.isScratch &&
      environments.some(
        (environment) =>
          environment.environmentId === member.environmentId &&
          environment.connection.phase === "connected",
      ),
  );
  return checkouts.map((member) => (
    <CheckoutFactory
      key={member.physicalProjectKey}
      member={member}
      showCheckout={checkouts.length > 1}
    />
  ));
}

function CheckoutFactory({
  member,
  showCheckout,
}: {
  member: SidebarProjectGroupMember;
  showCheckout: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = member.environmentId;
  const projectId: ProjectId = member.id;
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const bind = useAtomCommand(issueTrackerEnvironment.bindProject, {
    label: "bind project to T3 tasks",
  });
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const factory = factoryProjectSettingsOf(settings, projectId);

  const defaultModel = resolveProjectSettings(settings, projectId).settings.defaultModelSelection;
  const noModel = factory.builder === null && defaultModel === null;

  const save = async (patch: FactoryProjectSettingsPatch) => {
    const next = factorySettingsPatch(factory, projectId, patch, defaultModel);
    if (next === null) return;
    if (next.turnsOn) {
      const bound = await bind({
        environmentId,
        input: {
          projectId,
          binding: { tracker: IssueTrackerKind.make(TASK_TRACKER_KIND), scope: projectId },
        },
      });
      if (bound._tag !== "Success") return;
    }
    updateSettings(next.patch);
  };

  const instanceEntries = providerInstanceEntriesFor(providers, settings, projectId);
  const shown =
    factory.builder ??
    resolveDefaultModelSettingsPresentation(
      { entries: instanceEntries, providers, settings, projectId },
      m,
    ).selection ??
    null;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shown?.instanceId ?? null,
    shown?.model ?? null,
  );
  const numberRow = (key: keyof FactoryBudgets) => (
    <SettingsRow
      key={key}
      title={m(BUDGETS[key].title)}
      description={m(BUDGETS[key].description)}
      control={
        <Input
          key={factory.budgets[key]}
          type="number"
          min={1}
          className="w-24"
          defaultValue={factory.budgets[key]}
          aria-label={m(BUDGETS[key].title)}
          onBlur={(event) => {
            const value = Number.parseInt(event.target.value, 10);
            if (Number.isInteger(value) && value >= 1 && value !== factory.budgets[key]) {
              void save({ budgets: { [key]: value } });
            } else {
              event.target.value = String(factory.budgets[key]);
            }
          }}
        />
      }
    />
  );

  return (
    <SettingsSection id="project-factory" title={gt("Factory")}>
      <SettingsRow
        title={gt("Factory")}
        description={
          <>
            {gt(
              "Builds this project's T3 tasks into merged pull requests on its own. Its agents ask you in their own chats what they can't decide. On also turns on Workflows and lists the project's T3 tasks in Issues. Off starts no new tasks; running ones finish.",
            )}
            {showCheckout ? (
              <span className="mt-1 block truncate">
                {member.environmentLabel ?? gt("Environment")} · {member.workspaceRoot}
              </span>
            ) : null}
          </>
        }
        control={
          <Switch
            checked={factory.enabled}
            disabled={!factory.enabled && noModel}
            onCheckedChange={(checked) => void save({ enabled: Boolean(checked) })}
            aria-label={gt("Factory")}
          />
        }
      />
      <SettingsRow
        title={gt("Builder model")}
        description={
          noModel ? (
            <span className="text-destructive-foreground">
              {gt(
                "The factory can't start agents with an automatic model. Pick a builder model, or choose this project's model under New threads.",
              )}
            </span>
          ) : (
            gt("Builds each task. Unset uses the project's default model.")
          )
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {shown !== null ? (
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={shown.instanceId}
                model={shown.model}
                lockedProvider={null}
                instanceEntries={instanceEntries}
                modelOptionsByInstance={modelOptionsByInstance}
                isComposerOwned={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                triggerAriaLabel={gt("Builder model")}
                {...(factory.builder === null ? { triggerLabel: gt("Project default") } : {})}
                onInstanceModelChange={(instanceId, model) =>
                  void save({ builder: createModelSelection(instanceId, model) })
                }
              />
            ) : null}
            {factory.builder !== null && (defaultModel !== null || !factory.enabled) ? (
              <Button size="xs" variant="outline" onClick={() => void save({ builder: null })}>
                {gt("Use default")}
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={gt("Reviewer model")}
        description={gt(
          "Reviews each pull request in a thread of its own, never the builder's. Unset uses the builder's model, or the project's default model when the builder is unset too.",
        )}
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {shown !== null ? (
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={(factory.reviewer ?? shown).instanceId}
                model={(factory.reviewer ?? shown).model}
                lockedProvider={null}
                instanceEntries={instanceEntries}
                modelOptionsByInstance={modelOptionsByInstance}
                isComposerOwned={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                triggerAriaLabel={gt("Reviewer model")}
                {...(factory.reviewer === null
                  ? {
                      triggerLabel:
                        factory.builder === null ? gt("Project default") : gt("Same as builder"),
                    }
                  : {})}
                onInstanceModelChange={(instanceId, model) =>
                  void save({ reviewer: createModelSelection(instanceId, model) })
                }
              />
            ) : null}
            {factory.reviewer !== null ? (
              <Button size="xs" variant="outline" onClick={() => void save({ reviewer: null })}>
                {gt("Use default")}
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={gt("Merge method")}
        description={gt("How the factory merges a pull request its reviewer approved.")}
        control={
          <Select
            value={factory.mergeMethod}
            onValueChange={(value) => void save({ mergeMethod: value as PullRequestMergeMethod })}
          >
            <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt("Merge method")}>
              <SelectValue>
                {(value: PullRequestMergeMethod) => m(MERGE_METHODS[value])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(Object.keys(MERGE_METHODS) as PullRequestMergeMethod[]).map((method) => (
                <SelectItem key={method} hideIndicator value={method}>
                  {m(MERGE_METHODS[method])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt("Check before merging")}
        description={gt(
          "A shell command the factory runs on the pull request merged into its current base, right before merging; the base is in $BASE. A failure goes back to the builder. Empty merges without it.",
        )}
      >
        <div className="mt-3 max-w-2xl pb-3.5">
          <Input
            key={factory.checkCommand}
            className="w-full"
            defaultValue={factory.checkCommand}
            aria-label={gt("Check before merging")}
            onBlur={(event) => {
              const checkCommand = event.target.value.trim();
              if (checkCommand !== factory.checkCommand) void save({ checkCommand });
            }}
          />
        </div>
      </SettingsRow>
      <AdvancedSettings targetIds={[]}>
        {(Object.keys(BUDGETS) as Array<keyof FactoryBudgets>).map(numberRow)}
      </AdvancedSettings>
    </SettingsSection>
  );
}
