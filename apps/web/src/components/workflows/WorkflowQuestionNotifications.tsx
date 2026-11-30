import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  notificationTag,
  playNotificationSound,
  setWorkflowQuestionBadge,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { workflowQuestionsAtom } from "./workflowQuestions";
import {
  diffWorkflowQuestions,
  type KnownWorkflowQuestion,
  NOTHING_SEEN,
  workflowQuestionCount,
  workflowQuestionKey,
} from "./workflowQuestions.logic";

type ToastId = ReturnType<typeof toastManager.add>;

export function startWorkflowQuestionNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  let seen = NOTHING_SEEN;
  const shown = new Map<string, { toast?: ToastId; notification?: Notification }>();

  const isOpenOnScreen = (question: KnownWorkflowQuestion) => {
    const { pathname, search } = router.state.location;
    const at = search as { env?: string; run?: string };
    return (
      pathname === "/workflows" && at.env === question.environmentId && at.run === question.runId
    );
  };
  const open = (question: KnownWorkflowQuestion) =>
    void router.navigate({
      to: "/workflows",
      search: { env: question.environmentId, run: question.runId },
    });
  const close = (key: string) => {
    const entry = shown.get(key);
    if (entry === undefined) return;
    shown.delete(key);
    if (entry.toast !== undefined) toastManager.close(entry.toast);
    entry.notification?.close();
  };

  const present = (question: KnownWorkflowQuestion) => {
    const key = workflowQuestionKey(question);
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    const looking = document.visibilityState === "visible" && document.hasFocus();
    if (looking && isOpenOnScreen(question)) return;
    const title = m(msg("Workflow needs you"));
    if (hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (looking) {
      if (!inAppNotificationsEnabled) return;
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => {
          if (shown.get(key)?.toast === toastId) shown.delete(key);
        },
        type: "warning",
        title,
        description: question.title,
        data: {
          hideCopyButton: true,
          leadingIcon: (
            <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
          ),
        },
        actionProps: {
          children: m(msg("Open question")),
          onClick: () => {
            toastManager.close(toastId);
            open(question);
          },
        },
      });
      shown.set(key, { toast: toastId });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, {
        body: question.title,
        tag: notificationTag(`workflow-question:${key}`),
        silent: true,
      });
      shown.set(key, { notification });
      notification.addEventListener("click", () => {
        notification.close();
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        open(question);
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const syncBadge = () =>
    setWorkflowQuestionBadge(
      hasDesktopNotifications(getClientSettings().notificationMode)
        ? workflowQuestionCount(registry.get(workflowQuestionsAtom))
        : 0,
    );

  const unsubscribeQuestions = registry.subscribe(
    workflowQuestionsAtom,
    (across) => {
      const change = diffWorkflowQuestions(seen, across);
      seen = change.seen;
      for (const key of change.closed) close(key);
      const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
      if (notificationMode !== "off" || inAppNotificationsEnabled) {
        for (const question of change.opened) present(question);
      }
      syncBadge();
    },
    { immediate: true },
  );
  const unsubscribeSettings = subscribeClientSettings(syncBadge);
  const unsubscribeRoute = router.subscribe("onResolved", () => {
    for (const [key, question] of seen.questions) {
      if (shown.has(key) && isOpenOnScreen(question)) close(key);
    }
  });

  return () => {
    unsubscribeQuestions();
    unsubscribeSettings();
    unsubscribeRoute();
    for (const key of Array.from(shown.keys())) close(key);
    setWorkflowQuestionBadge(0);
  };
}
