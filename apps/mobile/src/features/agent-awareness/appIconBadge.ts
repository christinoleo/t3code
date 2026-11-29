import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { workflowsNeedsYouCountAtom } from "../../state/factory";

export function installAppIconBadge(): () => void {
  // Android launchers badge from active notifications, and expo-notifications cancels every
  // notification when the count there is set to 0.
  if (Platform.OS !== "ios") return () => undefined;
  return appAtomRegistry.subscribe(
    workflowsNeedsYouCountAtom,
    (count) => {
      void Notifications.setBadgeCountAsync(count).catch(() => undefined);
    },
    { immediate: true },
  );
}
