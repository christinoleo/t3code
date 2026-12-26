import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { useGT } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import { UsageRow } from "./ThreadDetailsUsage";

// Fork-only: its own file, so upstream's ThreadDetailsMachineLoad gains only two lines.
export function ThreadDetailsSwapRow({ snapshot }: { readonly snapshot: HostResourcesSnapshot }) {
  const gt = useGT();
  const total = snapshot.swapTotalBytes ?? null;
  const free = snapshot.swapFreeBytes ?? null;
  if (total === null || free === null || total <= 0) return null;
  const used = Math.max(0, total - free);
  return (
    <UsageRow
      label={gt({ context: "machine load row label" })`Swap`}
      fill={Math.round(Math.min(1, used / total) * 100)}
      tone={null}
      muted
      value={`${formatBytes(used)} / ${formatBytes(total)}`}
      tooltip={<span className="text-foreground">{gt`${{ free: formatBytes(free) }} free`}</span>}
    />
  );
}
