import type { HostResourcesSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import { UsageRow } from "./ThreadDetailsUsage";

// Fork-only: kept out of ThreadDetailsMachineLoad so upstream merges touch that file by one line.
export function ThreadDetailsSwapRow({ snapshot }: { readonly snapshot: HostResourcesSnapshot }) {
  const gt = useGT();
  const total = snapshot.swapTotalBytes ?? null;
  const free = snapshot.swapFreeBytes ?? null;
  if (total === null || free === null || total <= 0) return null;
  const used = Math.max(0, total - free);
  return (
    <UsageRow
      label={gt("Swap", { $context: "machine load row label" })}
      fill={Math.round(Math.min(1, used / total) * 100)}
      tone={null}
      muted
      value={`${formatBytes(used)} / ${formatBytes(total)}`}
      tooltip={
        <span className="text-foreground">
          {gt("{free} free", { free: formatBytes(free) })}
        </span>
      }
    />
  );
}
