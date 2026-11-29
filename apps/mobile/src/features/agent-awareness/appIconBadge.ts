import * as Notifications from "expo-notifications";

import { appAtomRegistry } from "../../state/atom-registry";
import { workflowsNeedsYouCountAtom } from "../../state/factory";

/** The app icon counts what waits on a person in Workflows, as the Workflows tab does. */
export function installAppIconBadge(): () => void {
  return appAtomRegistry.subscribe(
    workflowsNeedsYouCountAtom,
    (count) => {
      // The launcher may not support badges, or permission may be off; neither is an error here.
      void Notifications.setBadgeCountAsync(count).catch(() => undefined);
    },
    { immediate: true },
  );
}
