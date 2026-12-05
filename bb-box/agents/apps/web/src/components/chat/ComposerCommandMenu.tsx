import type { PlaceEntry } from "@bb-box/agents-client/panels";
import { formatProviderSkillDisplayName } from "@bb-box/agents-shared/inlineSkills";
import type { ComposerPathSearchTarget } from "~/model/state/threads";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "~/model/providerSkills";
import {
  type ProviderDriverKind,
  type PullRequestContextMetadata,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@bb-box/agents-shared/types";
import {
  BlocksIcon,
  FolderIcon,
  MessagesSquareIcon,
  PackageIcon,
  SettingsIcon,
  UserRoundIcon,
  type AppIcon,
} from "~/lib/icons";
import { memo, useLayoutEffect, useRef } from "react";

import {
  type ComposerSlashCommand,
  type ComposerTriggerKind,
} from "../../composer-logic";
import { cn } from "~/lib/utils";
import { Badge } from "@astryxdesign/core/Badge";
import { Item } from "@astryxdesign/core/Item";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { ComposerBanner } from "./ComposerBanner";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";

export type ComposerCommandItem =
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: PlaceEntry["kind"];
      searchTarget: ComposerPathSearchTarget;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      provider: ProviderDriverKind;
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      provider: ProviderDriverKind;
      skill: ServerProviderSkill;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "pull-request";
      pullRequest: PullRequestContextMetadata;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread";
      thread: ScopedThreadRef;
      label: string;
      description: string;
    };

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  return (
    <ComposerBanner.Surface
      ref={listRef}
      className="flex min-h-0 w-full flex-col overflow-hidden pb-(--chat-composer-attachment-overlap)"
      data-composer-command-drawer="true"
    >
      {props.items.length > 0 ? (
        <div
          id={props.listId}
          role="listbox"
          aria-label={
            props.triggerKind
              ? LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]
              : undefined
          }
          className="flex max-h-72 min-h-0 scroll-pb-6 flex-col gap-px overflow-y-auto overscroll-contain p-1.5"
        >
          {props.items.map((item) => (
            <ComposerCommandMenuItem
              key={item.id}
              optionId={composerSuggestionOptionId(props.listId, item.id)}
              item={item}
              triggerKind={props.triggerKind}
              resolvedTheme={props.resolvedTheme}
              isActive={props.activeItemId === item.id}
              onHighlight={props.onHighlightedItemChange}
              onSelect={props.onSelect}
            />
          ))}
        </div>
      ) : (
        <div className="px-4 pt-3 pb-3">
          <p className="text-muted-foreground text-xs">
            {props.isLoading
              ? props.triggerKind === "skill"
                ? "Searching workspace skills..."
                : props.triggerKind === "pull-request"
                  ? "Finding pull request..."
                  : "Searching workspace files..."
              : (props.emptyStateText ??
                (props.triggerKind === "skill"
                  ? "No skills found. Try / to browse provider commands."
                  : props.triggerKind === "path"
                    ? "No matching files or folders."
                    : "No matching command."))}
          </p>
        </div>
      )}
    </ComposerBanner.Surface>
  );
});

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  optionId: string;
  item: ComposerCommandItem;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const skillSourceKind =
    props.item.type === "skill"
      ? resolveProviderSkillSourceKind(props.item.skill)
      : null;
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill"
      ? props.item.skill
      : null;
  const pullRequestPresentation =
    props.item.type === "pull-request"
      ? resolvePullRequestState(props.item.pullRequest)
      : null;

  const startContent =
    props.item.type === "path" ? (
      <PierreEntryIcon
        pathValue={props.item.path}
        kind={props.item.pathKind}
        theme={props.resolvedTheme}
      />
    ) : props.item.type === "thread" ? (
      <MessagesSquareIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    ) : pullRequestPresentation ? (
      <pullRequestPresentation.Icon
        role="img"
        aria-label={pullRequestPresentation.label}
        className={cn("size-4 shrink-0", pullRequestPresentation.toneClassName)}
      />
    ) : undefined;
  return (
    <div
      id={props.optionId}
      role="option"
      aria-selected={props.isActive}
      data-composer-item-id={props.item.id}
      data-highlighted={props.isActive || undefined}
      className="cursor-pointer rounded-(--radius-element)"
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(props.item.id);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        props.onSelect(props.item);
      }}
    >
      <Item
        density="compact"
        layout="inline"
        isHighlighted={props.isActive}
        startContent={startContent}
        label={
          isSlashSkill ? (
            <span className="truncate font-medium">
              <span className="text-muted-foreground">/skill:</span>
              {formatProviderSkillDisplayName(isSlashSkill)}
            </span>
          ) : (
            <span className="truncate font-medium">{props.item.label}</span>
          )
        }
        description={props.item.description || undefined}
        endContent={
          skillSourceKind ? (
            <SkillSourceBadge
              kind={skillSourceKind}
              showSkillSuffix={props.triggerKind === "skill"}
            />
          ) : undefined
        }
      />
    </div>
  );
});

export function composerSuggestionOptionId(
  listId: string,
  itemId: string,
): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string> = {
  path: "Files and folders",
  "pull-request": "Pull requests",
  "slash-command": "Commands",
  skill: "Skills",
};

const SKILL_SOURCE_ICON_BY_KIND: Record<ProviderSkillSourceKind, AppIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<ProviderSkillSourceKind, string> = {
  app: "App",
  repo: "Repo",
  project: "Project",
  personal: "Personal",
  system: "System",
  other: "Provider",
};

function SkillSourceBadge(props: {
  kind: ProviderSkillSourceKind;
  showSkillSuffix: boolean;
}) {
  const Icon = SKILL_SOURCE_ICON_BY_KIND[props.kind];
  return (
    <Badge
      icon={<Icon aria-hidden="true" className="size-3 text-current" />}
      label={`${SKILL_SOURCE_LABEL_BY_KIND[props.kind]}${props.showSkillSuffix ? " Skill" : ""}`}
    />
  );
}
