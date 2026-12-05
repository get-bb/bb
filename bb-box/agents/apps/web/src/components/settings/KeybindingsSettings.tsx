import { useAtomValue } from "@effect/atom-react";
import { keybindingsAtom } from "../../state/server";
import { SearchIcon } from "~/lib/icons";
import { useLocation } from "@tanstack/react-router";
import { type RefObject, useRef, useState } from "react";
import { type KeybindingCommand } from "@bb-box/agents-shared/types";
import { Badge } from "@astryxdesign/core/Badge";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { InfoTip } from "@astryxdesign/core/InfoTip";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  buildKeybindingRows,
  filterKeybindingRows,
  buildKeybindingCommandOptions,
  commandLabel,
  groupKeybindingRows,
  type KeybindingGroup,
  type KeybindingRow,
} from "./KeybindingsSettings.logic";

import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { keybindingSearchAnchorId, searchableSetting } from "./settingsSearch";

/** A shortcut as Astryx `Kbd` keys: a literal "+" key (two empty parts) becomes "plus". */
export function keybindingKeys(value: string): string {
  const parts = value.split("+");
  const keys: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part === "") {
      keys.push("plus");
      index += 1;
    } else {
      keys.push(part.length === 1 ? part.toUpperCase() : part);
    }
  }
  return keys.join("+");
}

function KeybindingPill({ value }: { value: string }) {
  return <Kbd keys={keybindingKeys(value)} />;
}

function KeybindingsSearchInput({
  query,
  onChange,
  inputRef,
}: {
  query: string;
  onChange: (next: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <TextInput
      ref={inputRef}
      type="search"
      label="Search keybindings"
      isLabelHidden
      startIcon={SearchIcon}
      width="100%"
      value={query}
      onChange={onChange}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (query.length > 0) onChange("");
        else event.currentTarget.blur();
      }}
      placeholder="Search keybindings"
    />
  );
}

function KeybindingRowTitle({ row }: { row: KeybindingRow }) {
  return (
    <span className="flex items-center gap-2">
      <Tooltip
        content={row.command}
        placement="above"
        hasHoverIndication={false}
      >
        <span>{commandLabel(row.command)}</span>
      </Tooltip>
      {row.source === "Default" ? null : <Badge label={row.source} />}
    </span>
  );
}

// agents: the server keeps no keybindings of anyone's, so they are shown and not edited.
function KeybindingSettingsRow({
  row,
  anchorId,
}: {
  row: KeybindingRow;
  anchorId?: string | undefined;
}) {
  return (
    <SettingsRow
      id={anchorId}
      title={<KeybindingRowTitle row={row} />}
      description={
        <span className="flex items-center gap-1.5">
          <span>When</span>
          <Text type="code" size="sm" color="secondary" maxLines={1}>
            {row.when || "Always"}
          </Text>
        </span>
      }
      control={
        row.key.length > 0 ? (
          <KeybindingPill value={row.key} />
        ) : (
          <Text type="supporting">Unassigned</Text>
        )
      }
    />
  );
}

interface KeybindingsGroupsProps {
  groups: ReadonlyArray<KeybindingGroup>;
  anchorIds: ReadonlyMap<string, string>;
}

function KeybindingsGroups(props: KeybindingsGroupsProps) {
  const { groups, anchorIds } = props;
  return groups.map((group) => (
    <SettingsSection
      key={group.id}
      id={`keybindings-${group.id}`}
      title={group.title}
    >
      {group.rows.map((row) => (
        <KeybindingSettingsRow
          key={row.id}
          row={row}
          anchorId={anchorIds.get(row.id)}
        />
      ))}
    </SettingsSection>
  ));
}

function BrowserKeybindingNotice() {
  return (
    <InfoTip
      label="About shortcuts in the browser"
      content="The browser may claim some shortcuts first. The desktop app receives them all."
    />
  );
}

function keybindingAnchorIds(rows: ReturnType<typeof buildKeybindingRows>) {
  const ids = new Map<string, string>();
  const seen = new Set<KeybindingCommand>();
  for (const row of rows) {
    if (seen.has(row.command)) continue;
    seen.add(row.command);
    ids.set(row.id, keybindingSearchAnchorId(row.command));
  }
  return ids;
}

// Rows come from a hook so they are cached on the keybindings alone. Built inline, the
// compiler joins them to the query's cache scope (filtering might mutate them), and every
// keystroke rebuilds and re-renders every row.
function useKeybindingCatalog() {
  // agents: the app's defaults, less the commands for what is switched off in agents.ts.
  const merged = useAtomValue(keybindingsAtom);
  return {
    commandOptions: buildKeybindingCommandOptions(merged),
    allRows: buildKeybindingRows(merged),
  };
}

export function KeybindingsSettingsPanel() {
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTargetId = useLocation({
    select: (location) => location.hash.replace(/^#/, ""),
  });
  const [handledSearchTargetId, setHandledSearchTargetId] =
    useState(searchTargetId);

  if (searchTargetId !== handledSearchTargetId) {
    setHandledSearchTargetId(searchTargetId);
    if (searchTargetId.startsWith("keybinding-")) setQuery("");
  }
  const { allRows } = useKeybindingCatalog();
  const rows = filterKeybindingRows(allRows, query);
  const groups = groupKeybindingRows(rows);
  const anchorIds = keybindingAnchorIds(rows);

  return (
    <SettingsPageContainer
      title="Keybindings"
      description="The keyboard shortcuts Agents answers to, and where each one works."
      actions={<BrowserKeybindingNotice />}
    >
      <SettingsSection
        {...searchableSetting("keybindings")}
        hideTitle
        variant="plain"
      >
        <KeybindingsSearchInput
          query={query}
          onChange={setQuery}
          inputRef={searchInputRef}
        />
      </SettingsSection>

      <div className="flex flex-col gap-8">
        {groups.length > 0 ? (
          <KeybindingsGroups groups={groups} anchorIds={anchorIds} />
        ) : (
          <SettingsGroup>
            <div className="py-10">
              <EmptyState
                isCompact
                icon={<SearchIcon className="size-6" />}
                title="No keybindings match your search."
              />
            </div>
          </SettingsGroup>
        )}
      </div>
    </SettingsPageContainer>
  );
}
