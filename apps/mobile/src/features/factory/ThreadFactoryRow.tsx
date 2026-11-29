import { useNavigation } from "@react-navigation/native";
import { groupFactoryTasks } from "@t3tools/client-runtime/state/factory";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Keyboard, Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useFactorySourceThread } from "../../state/factory";

/** A strip above the composer for a chat that filed factory work; it opens the task list. */
export function ThreadFactoryRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const source = useFactorySourceThread(props.environmentId, props.threadId);
  if (source === null || source.tasks.length === 0) return null;
  const { open, finished } = groupFactoryTasks(source.tasks);
  const needsYou = open.filter((task) => task.state === "needs-you").length;
  const summary = [
    open.length > 0 ? gt("{count} open", { count: open.length }) : null,
    needsYou > 0 ? gt("{count, plural, one {# needs you} other {# need you}}", { count: needsYou }) : null,
    finished.length > 0 ? gt("{count} done", { count: finished.length }) : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const factoryLabel = gt("Factory", {
    $context: "thread details section: work this thread filed",
  });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open factory tasks, {summary}", { summary })}
      onPress={() => {
        Keyboard.dismiss();
        navigation.navigate("ThreadFactory", {
          environmentId: props.environmentId,
          threadId: props.threadId,
        });
      }}
      className={cn(
        "flex-row items-center gap-2 py-2 pr-4 pl-4 active:opacity-70",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <SymbolView
        name="wrench.and.screwdriver"
        size={12}
        tintColorClassName={
          needsYou > 0 ? "accent-warning-foreground" : "accent-foreground-muted"
        }
      />
      <Text className="text-xs text-foreground-muted">{factoryLabel}</Text>
      <View className="min-w-0 flex-1">
        <Text
          className={cn(
            "text-xs",
            needsYou > 0 ? "font-t3-medium text-warning-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {summary}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
    </Pressable>
  );
}
