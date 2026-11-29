import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { factoryPullRequestNumber, groupFactoryTasks } from "@t3tools/client-runtime/state/factory";
import type {
  EnvironmentId,
  FactorySourceTask,
  FactoryWorker,
  TaskState,
  ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useEnvironments } from "../../state/environments";
import { useFactorySourceThread } from "../../state/factory";
import { useLinkedThreadReach } from "../../state/linkedThread";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "../threads/threadAgentsPresentation";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";

const STATE_WORDS = {
  ready: msg("Ready", { $context: "factory task state" }),
  building: msg("Building", { $context: "factory task state" }),
  reviewing: msg("Reviewing", { $context: "factory task state" }),
  "needs-you": msg("Needs you", { $context: "factory task state" }),
  done: msg("Done", { $context: "factory task state" }),
  dropped: msg("Dropped", { $context: "factory task state" }),
} satisfies Record<TaskState, string>;

type FactoryTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export function ThreadFactorySheet({ route }: StaticScreenProps<FactoryTarget>) {
  const navigation = useNavigation();
  const openLinkedRead = useOpenLinkedThreadRead();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const target = route.params;
  const source = useFactorySourceThread(target.environmentId, target.threadId);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const { presentationById } = useEnvironments();
  const tasks = source?.tasks ?? [];
  const workerLink = (worker: FactoryWorker) =>
    worker.environmentId === target.environmentId
      ? { childThreadId: worker.threadId, remoteChild: undefined }
      : {
          childThreadId: null,
          remoteChild: {
            environmentId: worker.environmentId,
            threadId: worker.threadId,
            label:
              presentationById.get(worker.environmentId)?.entry.target.label ??
              gt("another machine"),
          },
        };
  const reach = useLinkedThreadReach(
    target.environmentId,
    tasks.flatMap((task) => task.workers.map(workerLink)),
  );
  const workerTarget = (worker: FactoryWorker) =>
    subagentThreadTarget(
      workerLink(worker),
      target.environmentId,
      reach.ownConnection,
      reach.isLinked,
    );
  const replaceSheetWithThread = (thread: FactoryTarget) =>
    navigation.dispatch(StackActions.replace("Thread", thread));
  const openWorker = (worker: SubagentThreadTarget, title: string) => {
    void Haptics.selectionAsync();
    if (worker.linked !== undefined) {
      openLinkedRead(worker, worker.linked, title, { source: target, replace: true });
      return;
    }
    replaceSheetWithThread({ environmentId: worker.environmentId, threadId: worker.threadId });
  };
  const openPullRequest = useOpenPullRequest({ replace: true });
  const { open, finished } = groupFactoryTasks(tasks);
  const doneLabel = gt("Done", { $context: "factory section: group of finished tasks" });
  const taskRow = (task: FactorySourceTask) => (
    <FactoryTaskRow
      key={task.key}
      task={task}
      workerTarget={workerTarget}
      onOpenWorker={openWorker}
      onOpenPullRequest={(url) => void openPullRequest(url)}
    />
  );
  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {tasks.length === 0 ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">
          <T>This chat has no factory work.</T>
        </Text>
      ) : (
        <>
          {open.map(taskRow)}
          {finished.length === 0 ? null : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: doneExpanded }}
                accessibilityLabel={
                  doneExpanded
                    ? gt("Collapse {label}", { label: doneLabel })
                    : gt("Expand {label}", { label: doneLabel })
                }
                onPress={() => setDoneExpanded((value) => !value)}
                className="flex-row items-center gap-2 py-3 active:opacity-70"
              >
                <SymbolView
                  name={doneExpanded ? "chevron.down" : "chevron.right"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text className="flex-1 font-t3-medium text-xs text-foreground-muted">
                  {doneLabel}
                </Text>
                <Text className="text-xs text-foreground-muted">{finished.length}</Text>
              </Pressable>
              {doneExpanded ? finished.map(taskRow) : null}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt("Factory", { $context: "thread details section: work this thread filed" })}
        onClose={() => navigation.goBack()}
      />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function FactoryTaskRow(props: {
  readonly task: FactorySourceTask;
  readonly workerTarget: (worker: FactoryWorker) => SubagentThreadTarget | null;
  readonly onOpenWorker: (worker: SubagentThreadTarget, title: string) => void;
  readonly onOpenPullRequest: (url: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { task } = props;
  const needsYou = task.state === "needs-you";
  return (
    <View className="border-b border-border py-3">
      <View className="flex-row items-center gap-2">
        <Text className="text-xs text-foreground-muted">{task.key}</Text>
        <Text className="min-w-0 flex-1 font-t3-medium text-sm text-foreground" numberOfLines={2}>
          {task.title}
        </Text>
        <Text
          className={cn(
            "text-xs",
            needsYou
              ? "rounded-sm bg-warning-surface px-1 font-t3-medium text-warning-foreground"
              : "text-foreground-muted",
          )}
        >
          {m(STATE_WORDS[task.state])}
        </Text>
      </View>
      {task.pullRequest === undefined ? null : (
        <SubRow
          accessibilityLabel={gt("Open pull request {number}", {
            number: factoryPullRequestNumber(task.pullRequest) ?? "",
          })}
          icon={
            <SymbolView
              name={PullRequestGlyph.pullRequest}
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
          }
          label={gt("Pull request")}
          detail={factoryPullRequestNumber(task.pullRequest)}
          onPress={() => props.onOpenPullRequest(task.pullRequest!)}
        />
      )}
      {task.workers.map((worker) => {
        const openTarget = props.workerTarget(worker);
        return (
          <SubRow
            key={`${worker.environmentId}:${worker.threadId}`}
            accessibilityLabel={gt("Open the worker's thread {step}", { step: worker.step })}
            icon={
              worker.running ? (
                <ActivityIndicator size="small" />
              ) : (
                <SymbolView
                  name="person.2"
                  size={14}
                  tintColorClassName="accent-foreground-muted"
                />
              )
            }
            label={worker.step}
            detail={null}
            onPress={
              openTarget === null
                ? undefined
                : () => props.onOpenWorker(openTarget, `${task.key} ${worker.step}`)
            }
          />
        );
      })}
    </View>
  );
}

function SubRow(props: {
  readonly accessibilityLabel: string;
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly detail: string | null;
  readonly onPress: (() => void) | undefined;
}) {
  const row = (
    <View className="flex-row items-center gap-2.5 py-2 pl-4">
      <View className="w-4 items-center">{props.icon}</View>
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
        {props.label}
      </Text>
      {props.detail === null ? null : (
        <Text className="text-xs text-foreground-muted">{props.detail}</Text>
      )}
      {props.onPress === undefined ? null : (
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-subtle" />
      )}
    </View>
  );
  return props.onPress === undefined ? (
    <View accessible>{row}</View>
  ) : (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      className="active:opacity-70"
    >
      {row}
    </Pressable>
  );
}
