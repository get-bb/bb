import type {
  ComposerAttachment,
  ComposerCommandSuggestion,
  ComposerCommandSuggestionGroup,
  ComposerCommandTrigger,
  ComposerMentionSuggestion,
} from "@get-bb/plugin/ui";
import { imageLabelsByPath } from "../attachments";
import type { MentionTarget } from "../editor/composer-mentions";

export interface AttachmentMentionSuggestion {
  kind: "attachment";
  key: string;
  text: string;
  fileName: string | null;
  mention: Extract<MentionTarget, { kind: "attachment" }>;
}

export type MenuMentionSuggestion =
  | ComposerMentionSuggestion
  | AttachmentMentionSuggestion;

export interface MenuMentionGroup {
  key: string;
  label: string;
  suggestions: readonly MenuMentionSuggestion[];
}

export type TypeaheadSuggestion =
  | MenuMentionSuggestion
  | ComposerCommandSuggestion;

export type MentionMenuState =
  | { kind: "hint" }
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "results";
      groups: readonly MenuMentionGroup[];
      refreshing: boolean;
    };

export type CommandMenuState =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "results";
      groups: readonly ComposerCommandSuggestionGroup[];
      refreshing: boolean;
    };

export type TypeaheadMenuState =
  | { trigger: "mention"; state: MentionMenuState }
  | {
      trigger: "command";
      char: ComposerCommandTrigger;
      state: CommandMenuState;
    };

function normalizeTerm(term: string): string {
  return term.trim().toLowerCase();
}

function attachmentMatchRank(
  names: readonly string[],
  query: string,
): number | null {
  const normalizedNames = names.map(normalizeTerm);
  if (query.length === 0 || normalizedNames.includes(query)) return 0;
  if (normalizedNames.some((name) => name.startsWith(query))) return 1;
  return normalizedNames.some((name) => name.includes(query)) ? 2 : null;
}

export function attachmentMentionGroup(
  attachments: readonly ComposerAttachment[],
  query: string,
): MenuMentionGroup | null {
  const normalizedQuery = normalizeTerm(query);
  const imageLabels = imageLabelsByPath(attachments);
  const suggestions = attachments
    .flatMap((attachment, index) => {
      const imageLabel = imageLabels.get(attachment.path);
      const label = imageLabel ?? attachment.name;
      const rank = attachmentMatchRank(
        [label, attachment.name],
        normalizedQuery,
      );
      if (rank === null) return [];
      const suggestion: AttachmentMentionSuggestion = {
        kind: "attachment",
        key: JSON.stringify(["attachment", attachment.path]),
        text: label,
        fileName: imageLabel === undefined ? null : attachment.name,
        mention: { kind: "attachment", path: attachment.path, label },
      };
      return [{ index, rank, suggestion }];
    })
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ suggestion }) => suggestion);
  return suggestions.length === 0
    ? null
    : { key: "attachments", label: "Attachments", suggestions };
}

function commandSuggestionKey(item: ComposerCommandSuggestion): string {
  return JSON.stringify([
    item.kind,
    item.source,
    item.origin,
    item.pluginId ?? null,
    item.name,
  ]);
}

export function typeaheadSuggestionKey(item: TypeaheadSuggestion): string {
  return item.kind === "command" ? commandSuggestionKey(item) : item.key;
}
