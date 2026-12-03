import { T, useGT, Var } from "gt-react";
import { BotIcon, ChevronDownIcon, PlusIcon, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";

const THREAD_LINEAGE_INITIAL_COUNT = 6;
const THREAD_LINEAGE_PAGE_COUNT = 12;

export function ThreadLineageRowList(props: {
  readonly hiddenCount: number;
  readonly onShowMore: () => void;
  readonly label?: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const listRef = useRef<HTMLUListElement>(null);
  const showMore = () => {
    const exhausting = props.hiddenCount <= THREAD_LINEAGE_PAGE_COUNT;
    props.onShowMore();
    // The button unmounts on the final page; focus the list so focus isn't dropped.
    if (exhausting) listRef.current?.focus({ preventScroll: true });
  };
  return (
    <>
      {/* ScrollArea's max-height viewport measures badly inside this scrolling panel. */}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label={props.label ?? gt("Related threads")}
        className="m-0 max-h-[13.5rem] list-none overflow-y-auto p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 has-data-workflow-expanded:max-h-[min(28rem,55dvh)]"
      >
        {props.children}
      </ul>
      {props.hiddenCount > 0 ? (
        <button
          type="button"
          onClick={showMore}
          className={`flex h-8 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground/70 hover:bg-black/[0.055] hover:text-foreground/80 dark:hover:bg-white/[0.075]`}
        >
          <PlusIcon aria-hidden className="size-4 shrink-0" />
          <T>
            Show <Var>{Math.min(props.hiddenCount, THREAD_LINEAGE_PAGE_COUNT)}</Var> more
          </T>
        </button>
      ) : null}
    </>
  );
}

export function ThreadLineageGroup<Row>(props: {
  readonly label: string | null;
  readonly rows: ReadonlyArray<Row>;
  readonly expanded: boolean;
  readonly failedCount: number;
  readonly icon?: LucideIcon;
  readonly listLabel?: string;
  readonly children: (rows: ReadonlyArray<Row>) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(props.expanded);
  const [visibleCount, setVisibleCount] = useState(THREAD_LINEAGE_INITIAL_COUNT);
  const Icon = props.icon ?? BotIcon;
  if (props.rows.length === 0) return null;
  const visibleRows = props.rows.slice(0, visibleCount);
  return (
    <div>
      {props.label ? (
        <ThreadDetailsControl aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {props.label}
          </span>
          {props.failedCount > 0 ? (
            <SectionHeaderStatus>
              <T>
                <Var>{props.failedCount}</Var> failed
              </T>
            </SectionHeaderStatus>
          ) : null}
          {expanded ? null : (
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
              {props.rows.length}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              THREAD_DETAILS_PANEL_CHEVRON_CLASS,
              "transition-transform",
              !expanded && "-rotate-90",
            )}
          />
        </ThreadDetailsControl>
      ) : null}
      {expanded ? (
        <ThreadLineageRowList
          hiddenCount={props.rows.length - visibleRows.length}
          onShowMore={() => setVisibleCount((count) => count + THREAD_LINEAGE_PAGE_COUNT)}
          {...(props.listLabel === undefined ? {} : { label: props.listLabel })}
        >
          {props.children(visibleRows)}
        </ThreadLineageRowList>
      ) : null}
    </div>
  );
}
