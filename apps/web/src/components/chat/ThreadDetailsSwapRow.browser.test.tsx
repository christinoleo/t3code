import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThreadDetailsSwapRow } from "./ThreadDetailsSwapRow";

const GiB = 1024 ** 3;
const snapshot = (swap: Partial<HostResourcesSnapshot>) =>
  ({
    sampledAt: 1,
    cpuUtilization: 0.1,
    cpuCount: 8,
    totalMemoryBytes: 16 * GiB,
    availableMemoryBytes: 8 * GiB,
    ...swap,
  }) as HostResourcesSnapshot;

describe("ThreadDetailsSwapRow", () => {
  it("shows used and total swap", async () => {
    await using screen = await render(
      <ThreadDetailsSwapRow
        snapshot={snapshot({ swapTotalBytes: 8 * GiB, swapFreeBytes: 6 * GiB })}
      />,
    );
    expect(screen.container.textContent).toContain("Swap");
    expect(screen.container.textContent).toContain("2.00 GB / 8.00 GB");
  });

  it("renders nothing when the server reports no swap", async () => {
    await using screen = await render(
      <ThreadDetailsSwapRow snapshot={snapshot({ swapTotalBytes: 0, swapFreeBytes: 0 })} />,
    );
    expect(screen.container.textContent).toBe("");
  });
});
