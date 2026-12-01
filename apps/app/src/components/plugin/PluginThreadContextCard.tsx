import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { ExperimentalThreadContextCardProps } from "@get-bb/plugin-sdk";
import { Button } from "@bb/shared-ui/button";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@bb/shared-ui/chrome-style-tokens";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { HEADER_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import {
  compareGroupedPlacement,
  type GroupedPlacement,
} from "@/lib/grouped-placement";
import {
  usePluginSlotKind,
  type PluginThreadContextItemSlot,
} from "@/lib/plugin-slots";
import { withLocalStorage } from "@/lib/browser-storage";
import {
  createSyncedPreferenceAtom,
  syncedPreferenceKnownAtom,
  type LastKnownPreferenceStore,
} from "@/lib/ui-preferences/synced-preference-atom";
import { InfoSectionHeading } from "@/components/secondary-panel/info/info-list";
import { PluginSlotMount } from "./PluginSlotMount";
import { useOrderedReveal } from "@/lib/lazy-parts";
import {
  ThreadContextCardPaneContext,
  usePaneState,
} from "./thread-context-card-pane";
import {
  THREAD_CONTEXT_CARD_SECTION_HEADING_CLASS,
  ThreadContextCardSectionScopeContext,
  useThreadContextCardSectionCollapse,
} from "./ThreadContextCardSection";
import { threadContextSegmentKey } from "./PluginThreadContextSegments";

export type ThreadContextCardLayout = "card" | "banner";

const TRANSCRIPT_MAX_WIDTH_PX = 760;
const CARD_WIDTH_PX = 288;
const RESERVED_WIDTH_PX = CARD_WIDTH_PX + 24;
const TRANSCRIPT_CENTERED_MIN_WIDTH_PX =
  TRANSCRIPT_MAX_WIDTH_PX + 2 * RESERVED_WIDTH_PX;

export function resolveThreadContextCardLayout(
  paneWidth: number,
): ThreadContextCardLayout {
  return paneWidth - RESERVED_WIDTH_PX >= TRANSCRIPT_MAX_WIDTH_PX
    ? "card"
    : "banner";
}

const PINNED_LAST_KNOWN_KEY = "bb.threadContextCard.pinned";

const pinnedLastKnown: LastKnownPreferenceStore<boolean> = {
  read: () =>
    withLocalStorage((storage) => {
      const stored = storage.getItem(PINNED_LAST_KNOWN_KEY);
      return stored === "true" ? true : stored === "false" ? false : null;
    }, null),
  write: (value) =>
    withLocalStorage(
      (storage) => storage.setItem(PINNED_LAST_KNOWN_KEY, String(value)),
      undefined,
    ),
};

export const threadContextCardPinnedAtom = createSyncedPreferenceAtom(
  "threadContextCard.pinned",
  pinnedLastKnown,
);
const pinnedKnownAtom = syncedPreferenceKnownAtom("threadContextCard.pinned");

interface ThreadCardChoice {
  threadId: string;
  shown: boolean;
}

export interface ThreadContextCardEntry extends GroupedPlacement {
  pluginId: string;
  id: string;
  generation: number;
  component: ComponentType<ExperimentalThreadContextCardProps>;
  legacyTitle: string | null;
}

export interface ThreadContextCardPaneState {
  props: ExperimentalThreadContextCardProps;
  rows: readonly ThreadContextCardEntry[];
  sections: readonly ThreadContextCardEntry[];
  layout: ThreadContextCardLayout;
  setLayout(layout: ThreadContextCardLayout): void;
  popoverOpen: boolean;
  setPopoverOpen(open: boolean): void;
  hasItems: boolean;
  threadChoice: boolean | null;
  setThreadChoice(shown: boolean | null): void;
  cardElement: HTMLDivElement | null;
  setCardElement(element: HTMLDivElement | null): void;
}

function cardEntries(
  items: readonly PluginThreadContextItemSlot[],
  kind: "row" | "section",
): ThreadContextCardEntry[] {
  return items
    .flatMap(({ pluginId, id, generation, group, order, card }) =>
      card?.kind === kind
        ? [
            {
              pluginId,
              id,
              generation,
              group,
              ...(order === undefined ? {} : { order }),
              component: card.component,
              legacyTitle: card.kind === "section" ? card.legacyTitle : null,
            },
          ]
        : [],
    )
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) =>
      compareGroupedPlacement(left.entry, left.index, right.entry, right.index),
    )
    .map(({ entry }) => entry);
}

const ORDERED_CARD_ENTRIES = {
  key: (entry: ThreadContextCardEntry) =>
    `${entry.pluginId}/${entry.id}/${entry.generation}`,
  parts: (entry: ThreadContextCardEntry) => [entry.component],
};

export function ThreadContextCardProvider({
  enabled,
  coreItems,
  threadId,
  projectId,
  environment,
  children,
}: ExperimentalThreadContextCardProps & {
  enabled: boolean;
  coreItems: readonly PluginThreadContextItemSlot[];
  children: ReactNode;
}) {
  const pluginItems = usePluginSlotKind("threadContextItems");
  const [layout, setLayout] = useState<ThreadContextCardLayout>("banner");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [choice, setChoice] = useState<ThreadCardChoice | null>(null);
  const threadChoice = choice?.threadId === threadId ? choice.shown : null;
  const setThreadChoice = useCallback(
    (shown: boolean | null) =>
      setChoice(shown === null ? null : { threadId, shown }),
    [threadId],
  );
  const [cardElement, setCardElement] = useState<HTMLDivElement | null>(null);
  const environmentId = environment?.id ?? null;
  const sortedRows = useMemo(
    () => (enabled ? cardEntries([...coreItems, ...pluginItems], "row") : []),
    [coreItems, enabled, pluginItems],
  );
  const sortedSections = useMemo(
    () =>
      enabled ? cardEntries([...coreItems, ...pluginItems], "section") : [],
    [coreItems, enabled, pluginItems],
  );
  const rows = useOrderedReveal(sortedRows, ORDERED_CARD_ENTRIES);
  const sections = useOrderedReveal(sortedSections, ORDERED_CARD_ENTRIES);
  const hasItems = sortedRows.length + sortedSections.length > 0;
  const value = useMemo<ThreadContextCardPaneState>(
    () => ({
      props: {
        threadId,
        projectId,
        environment: environmentId === null ? null : { id: environmentId },
      },
      rows,
      sections,
      layout,
      setLayout,
      popoverOpen,
      setPopoverOpen,
      hasItems,
      threadChoice,
      setThreadChoice,
      cardElement,
      setCardElement,
    }),
    [
      cardElement,
      environmentId,
      hasItems,
      setThreadChoice,
      threadChoice,
      layout,
      popoverOpen,
      projectId,
      rows,
      sections,
      threadId,
    ],
  );
  return (
    <ThreadContextCardPaneContext.Provider value={value}>
      {children}
    </ThreadContextCardPaneContext.Provider>
  );
}

export function WithoutThreadContextCard({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <ThreadContextCardPaneContext.Provider value={null}>
      {children}
    </ThreadContextCardPaneContext.Provider>
  );
}

function useCardShown(state: ThreadContextCardPaneState | null): boolean {
  const pinned = useAtomValue(threadContextCardPinnedAtom);
  const pinnedKnown = useAtomValue(pinnedKnownAtom);
  if (state === null) return false;
  return state.threadChoice ?? (pinnedKnown && pinned);
}

export function useThreadContextCardTranscriptCenteredMinWidth():
  | number
  | undefined {
  const state = usePaneState();
  const shown = useCardShown(state);
  return state !== null && state.layout === "card" && shown
    ? TRANSCRIPT_CENTERED_MIN_WIDTH_PX
    : undefined;
}

const CONTENT_SELECTOR =
  "[data-thread-context-card-body] :not([data-bb-plugin-root])";

const EMPTY_BLOCK_CLASS =
  "[&:not(:has([data-thread-context-card-body]_:not([data-bb-plugin-root])))]:hidden";

const SECTION_DIVIDER_CLASS =
  "[:is([data-thread-context-card-rows],[data-thread-context-card-section]):has([data-thread-context-card-body]_:not([data-bb-plugin-root]))~&]:mt-2 [:is([data-thread-context-card-rows],[data-thread-context-card-section]):has([data-thread-context-card-body]_:not([data-bb-plugin-root]))~&]:border-t [:is([data-thread-context-card-rows],[data-thread-context-card-section]):has([data-thread-context-card-body]_:not([data-bb-plugin-root]))~&]:border-border [:is([data-thread-context-card-rows],[data-thread-context-card-section]):has([data-thread-context-card-body]_:not([data-bb-plugin-root]))~&]:pt-2";

const SHOW_EMPTY_STATE_CLASS =
  "contents [&:not(:has([data-thread-context-card-body]_:not([data-bb-plugin-root])))>[data-thread-context-card-empty]]:flex";

const LEGACY_FRAME_SCOPE = { kind: "legacyFrame" } as const;

function ThreadContextCardSectionView({
  sectionKey,
  legacyTitle,
  children,
}: {
  sectionKey: string;
  legacyTitle: string | null;
  children: ReactNode;
}) {
  const collapse = useThreadContextCardSectionCollapse(sectionKey);
  const bodyId = useId();
  const scope = useMemo(
    () =>
      legacyTitle === null
        ? { kind: "foldable" as const, sectionKey }
        : LEGACY_FRAME_SCOPE,
    [legacyTitle, sectionKey],
  );
  const body = (
    <div data-thread-context-card-body="" className="contents">
      <ThreadContextCardSectionScopeContext.Provider value={scope}>
        {children}
      </ThreadContextCardSectionScopeContext.Provider>
    </div>
  );
  return (
    <section
      data-thread-context-card-section=""
      className={cn(SECTION_DIVIDER_CLASS, EMPTY_BLOCK_CLASS)}
    >
      {legacyTitle === null ? (
        body
      ) : (
        <>
          <InfoSectionHeading
            label={legacyTitle}
            collapse={collapse}
            bodyId={bodyId}
            className={THREAD_CONTEXT_CARD_SECTION_HEADING_CLASS}
          />
          <div id={bodyId} hidden={collapse.collapsed}>
            {body}
          </div>
        </>
      )}
    </section>
  );
}

function ThreadContextCardContent({
  state,
}: {
  state: ThreadContextCardPaneState;
}) {
  const { props } = state;
  return (
    <div className={SHOW_EMPTY_STATE_CLASS}>
      {state.rows.length > 0 ? (
        <div data-thread-context-card-rows="" className={EMPTY_BLOCK_CLASS}>
          <div data-thread-context-card-body="" className="contents">
            {state.rows.map((slot) => {
              const Component = slot.component;
              return (
                <PluginSlotMount
                  key={`${slot.pluginId}/${slot.id}/${slot.generation}/${props.threadId}`}
                  pluginId={slot.pluginId}
                  slotKind="threadContextCardRow"
                  slotId={slot.id}
                  instanceId={props.threadId}
                  crashResetKey={String(slot.generation)}
                  crashFallback={null}
                >
                  <Component {...props} />
                </PluginSlotMount>
              );
            })}
          </div>
        </div>
      ) : null}
      {state.sections.map((slot) => {
        const Component = slot.component;
        return (
          <ThreadContextCardSectionView
            key={`${slot.pluginId}/${slot.id}/${slot.generation}/${props.threadId}`}
            sectionKey={threadContextSegmentKey(slot)}
            legacyTitle={slot.legacyTitle}
          >
            <PluginSlotMount
              pluginId={slot.pluginId}
              slotKind="threadContextCardSection"
              slotId={slot.id}
              instanceId={props.threadId}
              crashResetKey={String(slot.generation)}
              crashFallback={null}
            >
              <Component {...props} />
            </PluginSlotMount>
          </ThreadContextCardSectionView>
        );
      })}
      <div
        data-thread-context-card-empty=""
        className="hidden flex-col gap-0.5 px-2 py-1.5 text-xs"
      >
        <span className="text-muted-foreground">Nothing to show yet</span>
        <span className="text-subtle-foreground">
          Changes, pull requests, and related threads show up here.
        </span>
      </div>
    </div>
  );
}

const CARD_CLASS =
  "overflow-y-auto overflow-x-hidden rounded-md border border-border bg-popover p-2 text-popover-foreground";

export function ThreadContextCard() {
  const state = usePaneState();
  const shown = useCardShown(state);
  const probeRef = useRef<HTMLSpanElement>(null);
  const setLayout = state?.setLayout;
  const setCardElement = state?.setCardElement;

  useLayoutEffect(() => {
    const overlay = probeRef.current?.closest<HTMLElement>(
      "[data-scroll-overlay]",
    );
    if (!overlay || !setLayout) return;
    const measure = () => resolveThreadContextCardLayout(overlay.clientWidth);
    setLayout(measure());
    return observeSharedResize(overlay, { read: measure, write: setLayout });
  }, [setLayout]);

  if (state === null) return null;
  return (
    <>
      <span ref={probeRef} aria-hidden className="hidden" />
      {state.layout !== "banner" ? (
        <div
          ref={setCardElement}
          role="group"
          aria-label="Thread context"
          data-thread-context-card=""
          hidden={!shown}
          className={cn(
            "pointer-events-auto max-h-[min(36rem,calc(100cqh-1.5rem))] w-72 shrink-0",
            CARD_CLASS,
          )}
        >
          <ThreadContextCardContent state={state} />
        </div>
      ) : null}
    </>
  );
}

const HEADER_BUTTON_CLASS = cn(
  HEADER_ICON_BUTTON_CLASS,
  CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
  "rounded-md p-0 aria-pressed:bg-transparent aria-pressed:text-subtle-foreground/75 aria-pressed:hover:bg-state-hover aria-pressed:hover:text-muted-foreground",
);

export function ThreadContextCardHeaderButton() {
  const state = usePaneState();
  const shown = useCardShown(state);
  const setPinned = useSetAtom(threadContextCardPinnedAtom);
  if (state === null) return null;
  if (state.layout !== "banner") {
    const label = shown ? "Unpin thread context" : "Pin thread context";
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-pressed={shown}
            className={HEADER_BUTTON_CLASS}
            onClick={() => {
              const hasContent =
                state.cardElement?.querySelector(CONTENT_SELECTOR) != null;
              if (hasContent) {
                setPinned(!shown);
                state.setThreadChoice(null);
              } else {
                state.setThreadChoice(!shown);
              }
            }}
          >
            <Icon name="LayoutList" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Popover open={state.popoverOpen} onOpenChange={state.setPopoverOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Thread context"
              className={HEADER_BUTTON_CLASS}
            >
              <Icon name="LayoutList" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Thread context</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        mobileTitle="Thread context"
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="max-h-[min(36rem,calc(100dvh-6rem))] w-72 overflow-y-auto p-0 shadow-none"
      >
        <div
          role="group"
          aria-label="Thread context"
          data-thread-context-card=""
          className="overflow-hidden p-2"
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button[data-thread-context-card-row]")
            ) {
              state.setPopoverOpen(false);
            }
          }}
        >
          <ThreadContextCardContent state={state} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
