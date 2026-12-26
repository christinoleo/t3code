import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { ProjectRail } from "./ProjectRail";

function touch(target: Element, type: string, x: number, y: number): TouchEvent {
  const point = new Touch({ identifier: 1, target, clientX: x, clientY: y });
  const event = new TouchEvent(type, {
    bubbles: true,
    cancelable: true,
    touches: type === "touchend" || type === "touchcancel" ? [] : [point],
    changedTouches: [point],
  });
  target.dispatchEvent(event);
  return event;
}

async function lift(target: Element, x: number, y: number) {
  await act(() => {
    touch(target, "touchstart", x, y);
    vi.advanceTimersByTime(400);
  });
}

// The system can take a touch away mid-gesture, and then no touchend follows.
async function cancelTouch(target: Element, x: number, y: number) {
  await act(() => touch(target, "touchcancel", x, y));
}

const opsTile = {
  kind: "thread-group",
  key: "thread-group:ops",
  threadGroup: { id: "ops", name: "ops" },
} as const;

function renderRail(onTileMenu = vi.fn(), onSelect = vi.fn()) {
  return render(
    <ProjectRail
      tiles={[opsTile]}
      threads={[]}
      selectedKeys={[]}
      onSelectAll={vi.fn()}
      onUnscope={vi.fn()}
      onSelect={onSelect}
      onMove={vi.fn()}
      onTileMenu={onTileMenu}
    />,
  );
}

const liveOpsThread = {
  id: "live",
  environmentId: "env",
  projectId: "p",
  group: { id: "ops", name: "ops" },
  pinnedAt: null,
  settledOverride: null,
  snoozedUntil: null,
  pendingGuestMessageCount: 0,
  latestRun: null,
  runtime: null,
} as unknown as Parameters<typeof ProjectRail>[0]["threads"][number];

function ScopedRail(props: { initialKeys: string[] }) {
  const [selectedKeys, setSelectedKeys] = useState(props.initialKeys);
  return (
    <ProjectRail
      tiles={[
        opsTile,
        {
          kind: "thread-group",
          key: "thread-group:docs",
          threadGroup: { id: "docs", name: "docs" },
        },
      ]}
      threads={[liveOpsThread]}
      selectedKeys={selectedKeys}
      onSelectAll={vi.fn()}
      onUnscope={(keys) => setSelectedKeys(selectedKeys.filter((key) => !keys.includes(key)))}
      onSelect={vi.fn()}
      onMove={vi.fn()}
      onTileMenu={vi.fn()}
    />
  );
}

describe("ProjectRail hide idle", () => {
  it("takes idle tiles out of the filter, so a shown idle tile leaves the rail", async () => {
    // The toggle persists, and a hidden idle tile would be missing from the tests after this one.
    using _storage = { [Symbol.dispose]: () => localStorage.clear() };
    await using screen = await render(
      <ScopedRail initialKeys={["thread-group:ops", "thread-group:docs"]} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Hide idle projects" }));
    expect(screen.container.querySelector("button[aria-label=docs]")).toBeNull();
    expect(screen.container.querySelector("button[aria-label=ops]")).not.toBeNull();
  });
});

describe("ProjectRail touch", () => {
  it("lets a tap through after a lifted tile's drag is cancelled", async () => {
    await using screen = await renderRail();
    using _timers = fakeTimers();
    const tile = screen.container.querySelector("button[aria-label=ops]")!;
    const { x, y } = tile.getBoundingClientRect();
    await lift(tile, x + 4, y + 4);
    await cancelTouch(tile, x + 4, y + 4);

    await act(() => touch(tile, "touchstart", x + 4, y + 4));
    // A lifted touch cancels its compat mouse events, which would swallow this tap's click.
    expect(touch(tile, "touchend", x + 4, y + 4).defaultPrevented).toBe(false);
  });

  it("still opens the menu on a long press after a moved drag was cancelled", async () => {
    const onTileMenu = vi.fn();
    await using screen = await renderRail(onTileMenu);
    using _timers = fakeTimers();
    const tile = screen.container.querySelector("button[aria-label=ops]")!;
    const { x, y } = tile.getBoundingClientRect();
    await lift(tile, x + 4, y + 4);
    await act(() => touch(tile, "touchmove", x + 4, y + 30));
    await cancelTouch(tile, x + 4, y + 30);

    await lift(tile, x + 4, y + 4);
    await act(() => touch(tile, "touchend", x + 4, y + 4));
    expect(onTileMenu).toHaveBeenCalledWith(
      expect.objectContaining({ key: "thread-group:ops" }),
      expect.anything(),
    );
  });
});
