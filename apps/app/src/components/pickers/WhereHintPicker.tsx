import { useMemo, useRef, useState } from "react";
import type { Host } from "@bb/domain";
import { searchPickerOptions } from "@bb/fuzzy-match";
import { Button } from "@bb/shared-ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@bb/shared-ui/command";
import { useResetPickerScroll } from "@bb/shared-ui/hooks/use-reset-picker-scroll";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@bb/shared-ui/option-display";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { MachineLabel } from "@/components/machines/MachineLabel";
import { MachineStatusDot } from "@/components/machines/MachineStatusDot";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";
import {
  formatWhereHintLabel,
  type ResolvedWhereHint,
  type WhereHintPick,
  type WhereHintProjectOption,
  type WhereHintRecentOption,
} from "@/components/promptbox/where-hint";
import { formatRelativeTime } from "@/lib/relative-time";

const WHERE_HINT_SEARCH_MIN_OPTIONS = 8;
const AGENT_DECIDES_LABEL = "Agent decides";
const NO_RECENTS: readonly WhereHintRecentOption[] = [];
const NO_PROJECTS: readonly WhereHintProjectOption[] = [];
const ITEM_CLASS_NAME = cn(
  "gap-1.5 py-[0.3125rem] text-xs max-md:pointer-coarse:py-2",
  LIST_HOVER_TRANSITION,
);

const recentValue = (projectId: string, hostId: string) =>
  `recent:${projectId}/${hostId}`;
const projectValue = (projectId: string) => `project:${projectId}`;
const machineValue = (hostId: string) => `machine:${hostId}`;
const AGENT_DECIDES_VALUE = "agent-decides";

interface ChosenRowArgs {
  value: ResolvedWhereHint | null;
  currentProjectId: string | null;
  recents: readonly WhereHintRecentOption[];
  projects: readonly WhereHintProjectOption[];
}

function chosenRowValue({
  value,
  currentProjectId,
  recents,
  projects,
}: ChosenRowArgs): string | null {
  if (value === null) return AGENT_DECIDES_VALUE;
  const { hostId } = value;
  const project =
    currentProjectId === null
      ? null
      : (projects.find((option) => option.projectId === currentProjectId) ??
        null);
  if (project !== null && hostId !== null) {
    const pair = recents.some(
      (recent) =>
        recent.projectId === project.projectId && recent.hostId === hostId,
    );
    if (pair) return recentValue(project.projectId, hostId);
  }
  if (
    project !== null &&
    (hostId === null || project.defaultSource?.hostId === hostId)
  ) {
    return projectValue(project.projectId);
  }
  return hostId === null ? null : machineValue(hostId);
}

export interface WhereHintPickerProps {
  value: ResolvedWhereHint | null;
  currentProjectId: string | null;
  recents: readonly WhereHintRecentOption[];
  projects: readonly WhereHintProjectOption[];
  machines: readonly Host[];
  machineProviders?: readonly MachineProviderPresentation[];
  projectLocked?: boolean;
  disabled?: boolean;
  className?: string;
  onPick: (pick: WhereHintPick) => void;
}

function Chosen({ shown }: { shown: boolean }) {
  return (
    <Icon
      name="Check"
      className={cn(
        "ml-auto size-4 shrink-0",
        shown ? "opacity-100" : "opacity-0",
      )}
      aria-hidden
    />
  );
}

export function WhereHintPicker({
  value,
  currentProjectId,
  recents,
  projects,
  machines,
  machineProviders = [],
  projectLocked = false,
  disabled = false,
  className,
  onPick,
}: WhereHintPickerProps) {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const commandRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useResetPickerScroll<HTMLDivElement>(searchQuery);
  const offeredRecents = projectLocked ? NO_RECENTS : recents;
  const offeredProjects = projectLocked ? NO_PROJECTS : projects;
  const showSearch =
    offeredRecents.length + offeredProjects.length + machines.length >
    WHERE_HINT_SEARCH_MIN_OPTIONS;
  const filteredRecents = useMemo(
    () =>
      searchPickerOptions({
        options: offeredRecents,
        query: searchQuery,
        getLabel: (recent) => `${recent.projectName} on ${recent.hostName}`,
      }),
    [offeredRecents, searchQuery],
  );
  const filteredProjects = useMemo(
    () =>
      searchPickerOptions({
        options: offeredProjects,
        query: searchQuery,
        getLabel: (project) => project.name,
      }),
    [offeredProjects, searchQuery],
  );
  const filteredMachines = useMemo(
    () =>
      searchPickerOptions({
        options: machines,
        query: searchQuery,
        getLabel: (machine) => machine.name,
      }),
    [machines, searchQuery],
  );
  const chosenRow = chosenRowValue({
    value,
    currentProjectId,
    recents: offeredRecents,
    projects: offeredProjects,
  });
  const label =
    value === null ? AGENT_DECIDES_LABEL : formatWhereHintLabel(value);
  const compactLabel =
    value === null
      ? AGENT_DECIDES_LABEL
      : (value.hostName ?? value.projectName ?? label);
  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setNow(Date.now());
    else setSearchQuery("");
  };
  const pick = (next: WhereHintPick) => {
    onPick(next);
    handleOpenChange(false);
  };
  const findMachineProvider = (host: Host) =>
    machineProviders.find(
      (provider) => provider.id === host.machineProviderId,
    ) ?? null;
  const nothingFound =
    searchQuery.trim().length > 0 &&
    filteredRecents.length === 0 &&
    filteredProjects.length === 0 &&
    filteredMachines.length === 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Where to work: ${label}`}
          disabled={disabled}
          data-promptbox-shrinkable-control=""
          data-where-hint={value === null ? "" : label}
          className={cn(
            OPTION_BASE_CLASS_NAME,
            !disabled && OPTION_INTERACTIVE_CLASS_NAME,
            !disabled && LIST_HOVER_TRANSITION,
            OPTION_MUTED_CLASS_NAME,
            disabled && "cursor-default disabled:opacity-100",
            className,
          )}
        >
          <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME}>
            <Icon name="Target" className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate" data-promptbox-full-label="">
              {label}
            </span>
            <span className="min-w-0 truncate" data-promptbox-compact-label="">
              {compactLabel}
            </span>
          </span>
          {disabled ? null : (
            <Icon
              name="ChevronDown"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Where to work"
        mobileTitle="Where to work"
        autoFocusRef={showSearch ? searchInputRef : commandRef}
        className="flex max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))] w-80 flex-col overflow-hidden p-0 max-md:min-h-0 max-md:w-full max-md:flex-1"
      >
        <Command
          ref={commandRef}
          label="Where to work"
          shouldFilter={false}
          className="min-h-0"
        >
          {showSearch ? (
            <CommandInput
              ref={searchInputRef}
              aria-label="Search projects and machines"
              placeholder="Search projects and machines"
              value={searchQuery}
              onValueChange={setSearchQuery}
              className="h-8 text-xs"
            />
          ) : null}
          <CommandList
            ref={listRef}
            className="min-h-0 max-h-none flex-1 overscroll-contain"
          >
            {filteredRecents.length > 0 ? (
              <CommandGroup heading="Recent">
                {filteredRecents.map((recent) => (
                  <CommandItem
                    key={`${recent.projectId}/${recent.hostId}`}
                    value={recentValue(recent.projectId, recent.hostId)}
                    onSelect={() =>
                      pick({
                        kind: "pair",
                        projectId: recent.projectId,
                        hostId: recent.hostId,
                      })
                    }
                    className={ITEM_CLASS_NAME}
                  >
                    <Icon
                      name="Folder"
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span className="min-w-0 truncate">
                      {recent.projectName}
                    </span>
                    <span className="shrink-0 text-muted-foreground">on</span>
                    <span className="min-w-0 truncate">{recent.hostName}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
                      <span className="text-2xs text-muted-foreground tabular-nums">
                        {formatRelativeTime({ timestamp: recent.usedAt, now })}
                      </span>
                      <Chosen
                        shown={
                          chosenRow ===
                          recentValue(recent.projectId, recent.hostId)
                        }
                      />
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {filteredProjects.length > 0 ? (
              <CommandGroup heading="Projects">
                {filteredProjects.map((project) => (
                  <CommandItem
                    key={project.projectId}
                    value={projectValue(project.projectId)}
                    onSelect={() =>
                      pick({ kind: "project", projectId: project.projectId })
                    }
                    className={ITEM_CLASS_NAME}
                  >
                    <Icon
                      name="Folder"
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span className="max-w-[45%] shrink-0 truncate">
                      {project.name}
                    </span>
                    {project.defaultSource === null ? null : (
                      <span
                        className="min-w-0 truncate text-2xs text-muted-foreground"
                        title={`${project.defaultSource.path} on ${project.defaultSource.hostName}`}
                      >
                        {project.defaultSource.hostName} ·{" "}
                        {project.defaultSource.path}
                      </span>
                    )}
                    <Chosen
                      shown={chosenRow === projectValue(project.projectId)}
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {filteredMachines.length > 0 ? (
              <CommandGroup heading="Machines">
                {filteredMachines.map((machine) => {
                  const connected = machine.status === "connected";
                  return (
                    <CommandItem
                      key={machine.id}
                      value={machineValue(machine.id)}
                      data-offline={connected ? undefined : ""}
                      onSelect={() =>
                        pick({ kind: "machine", hostId: machine.id })
                      }
                      className={cn(
                        ITEM_CLASS_NAME,
                        !connected && "opacity-60",
                      )}
                    >
                      <MachineStatusDot connected={connected} />
                      <MachineLabel
                        host={machine}
                        machineProvider={findMachineProvider(machine)}
                        iconClassName="size-3"
                        nameClassName="text-xs"
                      />
                      {connected ? null : (
                        <span className="shrink-0 text-2xs text-muted-foreground">
                          offline
                        </span>
                      )}
                      <Chosen shown={chosenRow === machineValue(machine.id)} />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ) : null}
            {nothingFound ? (
              <div className="px-2 py-1.5 text-xs text-muted-foreground max-md:pointer-coarse:py-2">
                Nothing found
              </div>
            ) : null}
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value={AGENT_DECIDES_VALUE}
                onSelect={() => pick({ kind: "agent-decides" })}
                className={ITEM_CLASS_NAME}
              >
                <Icon
                  name="Bot"
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <span>{AGENT_DECIDES_LABEL}</span>
                <span className="text-2xs text-muted-foreground">No hint</span>
                <Chosen shown={chosenRow === AGENT_DECIDES_VALUE} />
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
