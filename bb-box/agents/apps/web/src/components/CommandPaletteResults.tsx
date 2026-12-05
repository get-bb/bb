import { type ResolvedKeybindingsConfig } from "@bb-box/agents-shared/types";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  CommandPaletteEmpty,
  CommandPaletteGroup as AstryxCommandPaletteGroup,
  CommandPaletteItem,
} from "@astryxdesign/core/CommandPalette";
import { Kbd } from "@astryxdesign/core/Kbd";
import { ChevronRightIcon } from "~/lib/icons";
import { type ReactNode, type RefObject } from "react";
import { shortcutLabelForCommand } from "../keybindings";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteRow,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { useCommandPaletteNavigation } from "./CommandPaletteContent";
import { ThreadSearchMatchExcerpt } from "./ThreadSearchMatch";

type ResultItem = CommandPaletteActionItem | CommandPaletteSubmenuItem;

interface CommandPaletteResultsProps {
  emptyStateMessage?: string;
  groups: ReadonlyArray<CommandPaletteGroup>;
  isActionsOnly: boolean;
  keybindings: ResolvedKeybindingsConfig;
}

function CommandPaletteEmptyState(props: {
  emptyStateMessage?: string;
  isActionsOnly: boolean;
}) {
  return (
    <CommandPaletteEmpty>
      {props.emptyStateMessage ??
        (props.isActionsOnly
          ? "No matching actions."
          : "No matching commands or threads.")}
    </CommandPaletteEmpty>
  );
}

/** Grouped results, rendered in full (the file picker's short lists). */
export function CommandPaletteResults(props: CommandPaletteResultsProps) {
  if (props.groups.length === 0) {
    return <CommandPaletteEmptyState {...props} />;
  }

  return (
    <>
      {props.groups.map((group) => {
        const rows = group.items.map((item) => (
          <CommandPaletteResultRow
            item={item}
            key={item.value}
            keybindings={props.keybindings}
          />
        ));
        return group.label ? (
          <AstryxCommandPaletteGroup heading={group.label} key={group.value}>
            {rows}
          </AstryxCommandPaletteGroup>
        ) : (
          rows
        );
      })}
    </>
  );
}

export function scrollCommandPaletteRowIntoView(
  list: LegendListRef | null,
  rowIndex: number,
) {
  const element = list?.getState?.().elementAtIndex(rowIndex);
  if (element instanceof HTMLElement) {
    element.scrollIntoView({ block: "nearest" });
    return;
  }
  void list?.scrollIndexIntoView?.({ index: rowIndex, animated: false });
}

interface CommandPaletteVirtualizedResultsProps extends Omit<
  CommandPaletteResultsProps,
  "groups"
> {
  rows: ReadonlyArray<CommandPaletteRow>;
  listRef: RefObject<LegendListRef | null>;
}

/**
 * The palette's results, virtualized: thread search can list every thread. The
 * parent scrolls keyboard highlights into view through `listRef`, since the
 * highlighted row may be unmounted.
 */
export function CommandPaletteVirtualizedResults({
  listRef,
  rows,
  ...props
}: CommandPaletteVirtualizedResultsProps) {
  const { highlightedValue } = useCommandPaletteNavigation();

  if (rows.length === 0) {
    return <CommandPaletteEmptyState {...props} />;
  }

  return (
    <LegendList<CommandPaletteRow>
      ref={listRef}
      data={rows}
      keyExtractor={(row) => row.key}
      getItemType={(row) => row.kind}
      extraData={highlightedValue}
      renderItem={({ item: row }) =>
        row.kind === "label" ? (
          <div
            aria-hidden="true"
            className={
              "select-none px-3 pb-1 text-xs text-muted-foreground" +
              (row.first ? " pt-1" : " pt-3")
            }
          >
            {row.label}
          </div>
        ) : (
          <div className="pb-0.5">
            <CommandPaletteResultRow
              item={row.item}
              keybindings={props.keybindings}
            />
          </div>
        )
      }
      estimatedItemSize={40}
      drawDistance={400}
      contentContainerClassName="p-1"
      className="min-h-0 overflow-x-hidden overscroll-y-contain"
    />
  );
}

export function CommandPaletteTitleIcon(props: { children: ReactNode }) {
  return (
    <span className="flex h-5 shrink-0 items-center self-start text-muted-foreground">
      {props.children}
    </span>
  );
}

function CommandPaletteResultRow(props: {
  item: ResultItem;
  keybindings: ResolvedKeybindingsConfig;
}) {
  const navigation = useCommandPaletteNavigation();
  const { item } = props;
  const shortcutLabel = item.shortcutCommand
    ? shortcutLabelForCommand(props.keybindings, item.shortcutCommand)
    : null;
  const isDisabled = item.disabled === true;

  return (
    <CommandPaletteItem
      id={navigation.optionId(item.value)}
      value={item.value}
      isDisabled={isDisabled}
      isHighlighted={!isDisabled && navigation.highlightedValue === item.value}
      isSelected={false}
      onMouseDown={(event) => {
        // Keep focus (and the IME) in the query field.
        event.preventDefault();
      }}
      onMouseMove={() => {
        if (!isDisabled && navigation.highlightedValue !== item.value) {
          navigation.highlight(item.value);
        }
      }}
      onSelect={() => {
        if (!isDisabled) navigation.execute(item.value);
      }}
    >
      <CommandPaletteTitleIcon>{item.icon}</CommandPaletteTitleIcon>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          {item.titleLeadingContent}
          <span className="truncate">{item.title}</span>
        </span>
        {item.threadContentMatch ? (
          <ThreadSearchMatchExcerpt match={item.threadContentMatch} />
        ) : null}
        {item.description ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {item.description}
          </span>
        ) : null}
      </span>
      {item.titleTrailingContent}
      {item.timestamp ? (
        <span className="min-w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {item.timestamp}
        </span>
      ) : null}
      {shortcutLabel ? <Kbd className="shrink-0" keys={shortcutLabel} /> : null}
      {item.kind === "submenu" ? (
        <ChevronRightIcon className="-me-0.5 ms-auto size-4 shrink-0 text-faint" />
      ) : null}
    </CommandPaletteItem>
  );
}
