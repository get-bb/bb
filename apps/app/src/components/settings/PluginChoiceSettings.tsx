import { useAtom, type WritableAtom } from "jotai";
import { useMemo, type SetStateAction } from "react";
import { z } from "zod";
import {
  diffRendererProviderAtom,
  sourceCodeRendererProviderAtom,
} from "@/components/code/codeRendererProvider";
import { threadHeaderTitleProviderAtom } from "@/components/plugin/PluginThreadHeaderTitle";
import { threadRailOutlineProviderAtom } from "@/components/plugin/thread-rail-outline-pick";
import { composerRendererProviderAtom } from "@/components/promptbox/composer-provider";
import { sidebarNavigationProviderAtom } from "@/components/sidebar/sidebarNavigationProvider";
import { threadListProviderAtom } from "@/components/sidebar/threadListProvider";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import {
  fileOpenerByFilenameAtom,
  fileOpenerPreferenceAtom,
} from "@/lib/file-opener-preference";
import {
  codeFencePicksAtom,
  messageDirectivePicksAtom,
  MARKDOWN_SETTINGS_TITLE,
  FILE_OPENERS_TITLE,
} from "@/lib/plugin-choice-picks";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  NO_AUTOMATIC_RULE,
  PLUGIN_ONLY_RULE,
  replacementProviderKey,
  REPLACEMENT_RULE,
  type ExclusiveRule,
} from "@/lib/plugin-replacement-preference";
import { getPluginDisplayName } from "@/lib/plugin-logos";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import {
  createRememberedPluginEntries,
  type MergedPluginEntries,
} from "@/lib/remembered-plugin-entries";
import {
  ReplacementProviderSetting,
  type BuiltInChoice,
} from "./ReplacementProviderSetting";

interface ChoiceClaimant {
  pluginId: string;
  id: string;
  title: string;
  description?: string;
  pending: boolean;
}

type StringPickAtom = WritableAtom<string, [SetStateAction<string>], void>;
type PickMapAtom = WritableAtom<
  Readonly<Record<string, string>>,
  [SetStateAction<Readonly<Record<string, string>>>],
  void
>;

interface SlotChoice {
  kind: "slot";
  label: string;
  description: string;
  claimants: readonly ChoiceClaimant[];
  atom: StringPickAtom;
  rule: ExclusiveRule;
  builtIn: BuiltInChoice | null;
}

interface KeyedChoice {
  kind: "keyed";
  noun: (keys: readonly string[]) => string;
  description: string | null;
  claimantsByKey: ReadonlyMap<string, readonly ChoiceClaimant[]>;
  atom: PickMapAtom;
  rule: ExclusiveRule;
  builtIn: BuiltInChoice | null;
}

const BB_BUILT_IN = "bb (built-in)";

type ChoiceGroup =
  | "slot:navigation"
  | "slot:thread-list"
  | "slot:source-code"
  | "slot:diffs"
  | "slot:composer"
  | "slot:thread-header-title"
  | "slot:thread-outline"
  | "file-openers"
  | "file-opener-filenames"
  | "code-fences"
  | "directives";

interface ClaimantEntry extends Omit<ChoiceClaimant, "pending"> {
  key: string;
  group: ChoiceGroup;
  member: string;
}

const claimantEntrySchema = z.object({
  key: z.string().min(1),
  group: z.enum([
    "slot:navigation",
    "slot:thread-list",
    "slot:source-code",
    "slot:diffs",
    "slot:composer",
    "slot:thread-header-title",
    "slot:thread-outline",
    "file-openers",
    "file-opener-filenames",
    "code-fences",
    "directives",
  ]),
  member: z.string(),
  pluginId: z.string().min(1),
  id: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
});

const rememberedChoiceClaimants = createRememberedPluginEntries(
  "settings-choice-claimants",
  claimantEntrySchema,
);

function claimantEntry(
  group: ChoiceGroup,
  member: string,
  claimant: Omit<ChoiceClaimant, "pending">,
): ClaimantEntry {
  return {
    key: [group, member, claimant.pluginId, claimant.id].join("\n"),
    group,
    member,
    pluginId: claimant.pluginId,
    id: claimant.id,
    title: claimant.title,
    ...(claimant.description === undefined
      ? {}
      : { description: claimant.description }),
  };
}

function claimantOf(
  entry: ClaimantEntry,
  pendingKeys: ReadonlySet<string>,
): ChoiceClaimant {
  return {
    pending: pendingKeys.has(entry.key),
    pluginId: entry.pluginId,
    id: entry.id,
    title: entry.title,
    ...(entry.description === undefined
      ? {}
      : { description: entry.description }),
  };
}

function claimantsIn(
  { entries, pendingKeys }: MergedPluginEntries<ClaimantEntry>,
  group: ChoiceGroup,
): ChoiceClaimant[] {
  return entries
    .filter((entry) => entry.group === group)
    .map((entry) => claimantOf(entry, pendingKeys));
}

function claimantsByMember(
  { entries, pendingKeys }: MergedPluginEntries<ClaimantEntry>,
  group: ChoiceGroup,
): ReadonlyMap<string, readonly ChoiceClaimant[]> {
  const grouped = new Map<string, ChoiceClaimant[]>();
  for (const entry of entries) {
    if (entry.group !== group) continue;
    const claimants = grouped.get(entry.member) ?? [];
    claimants.push(claimantOf(entry, pendingKeys));
    grouped.set(entry.member, claimants);
  }
  return grouped;
}

function useChoiceClaimantEntries(): MergedPluginEntries<ClaimantEntry> {
  const navigations = usePluginSlotKind("experimentalSidebarNavigations");
  const threadLists = usePluginSlotKind("threadLists");
  const composers = usePluginSlotKind("composers");
  const diffRenderers = usePluginSlotKind("diffRenderers");
  const sourceCodeRenderers = usePluginSlotKind("sourceCodeRenderers");
  const threadHeaderTitles = usePluginSlotKind("threadHeaderTitles");
  const threadRailOutlines = usePluginSlotKind("threadRailOutlines");
  const fileOpenerSlots = usePluginSlotKind("fileOpeners");
  const codeFenceRenderers = usePluginSlotKind("codeFenceRenderers");
  const messageDirectives = usePluginSlotKind("messageDirectives");
  const live = useMemo(() => {
    const titledByPlugin = (slot: { pluginId: string; id: string }) => ({
      pluginId: slot.pluginId,
      id: slot.id,
      title: getPluginDisplayName(slot.pluginId),
    });
    return [
      ...navigations.map((slot) => claimantEntry("slot:navigation", "", slot)),
      ...threadLists.map((slot) => claimantEntry("slot:thread-list", "", slot)),
      ...sourceCodeRenderers.map((slot) =>
        claimantEntry("slot:source-code", "", slot),
      ),
      ...diffRenderers.map((slot) => claimantEntry("slot:diffs", "", slot)),
      ...composers.map((slot) => claimantEntry("slot:composer", "", slot)),
      ...threadHeaderTitles.map((slot) =>
        claimantEntry("slot:thread-header-title", "", titledByPlugin(slot)),
      ),
      ...threadRailOutlines.map((slot) =>
        claimantEntry("slot:thread-outline", "", titledByPlugin(slot)),
      ),
      ...fileOpenerSlots.flatMap((opener) =>
        opener.extensions.map((extension) =>
          claimantEntry("file-openers", extension, opener),
        ),
      ),
      ...fileOpenerSlots.flatMap((opener) =>
        opener.filenames.map((filename) =>
          claimantEntry("file-opener-filenames", filename, opener),
        ),
      ),
      ...codeFenceRenderers.flatMap((renderer) =>
        renderer.languages.map((language) =>
          claimantEntry("code-fences", language, titledByPlugin(renderer)),
        ),
      ),
      ...messageDirectives.map((directive) =>
        claimantEntry("directives", directive.id, titledByPlugin(directive)),
      ),
    ];
  }, [
    codeFenceRenderers,
    composers,
    diffRenderers,
    fileOpenerSlots,
    messageDirectives,
    navigations,
    sourceCodeRenderers,
    threadHeaderTitles,
    threadLists,
    threadRailOutlines,
  ]);
  return rememberedChoiceClaimants.useEntries(live);
}

export interface PluginChoices {
  slots: readonly SlotChoice[];
  fileOpeners: KeyedChoice;
  fileOpenerFilenames: KeyedChoice;
  codeFences: KeyedChoice;
  directives: KeyedChoice;
}

export function usePluginChoices(): PluginChoices {
  const entries = useChoiceClaimantEntries();

  const slots: SlotChoice[] = [
    {
      kind: "slot",
      label: "Navigation",
      description:
        "What draws New thread, Plugins, Skills, and plugin pages in the sidebar.",
      claimants: claimantsIn(entries, "slot:navigation"),
      atom: sidebarNavigationProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      kind: "slot",
      label: "Sidebar thread list",
      description: "Which plugin draws your threads in the sidebar.",
      claimants: claimantsIn(entries, "slot:thread-list"),
      atom: threadListProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      kind: "slot",
      label: "Source code",
      description: "Source files in the file preview and plugin views.",
      claimants: claimantsIn(entries, "slot:source-code"),
      atom: sourceCodeRendererProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "Syntax highlighting and gutters from the bb code theme.",
      },
    },
    {
      kind: "slot",
      label: "Diffs",
      description: "File diffs in threads, the diff panel, and plugin views.",
      claimants: claimantsIn(entries, "slot:diffs"),
      atom: diffRendererProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "Unified and split diffs from the bb code theme.",
      },
    },
    {
      kind: "slot",
      label: "Composer",
      description:
        "The prompt box in threads, the New thread screen, and message editors.",
      claimants: claimantsIn(entries, "slot:composer"),
      atom: composerRendererProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      kind: "slot",
      label: "Thread header title",
      description: "The thread title at the top of a thread.",
      claimants: claimantsIn(entries, "slot:thread-header-title"),
      atom: threadHeaderTitleProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "The thread's name, renamed in place.",
      },
    },
    {
      kind: "slot",
      label: "Thread outline",
      description: "The outline of your messages beside a thread.",
      claimants: claimantsIn(entries, "slot:thread-outline"),
      atom: threadRailOutlineProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "A rail of your messages that jumps to each one.",
      },
    },
  ];

  const fileOpeners: KeyedChoice = {
    kind: "keyed",
    noun: (keys) => `${keys.map((key) => `.${key}`).join(", ")} files`,
    description: null,
    claimantsByKey: claimantsByMember(entries, "file-openers"),
    atom: fileOpenerPreferenceAtom,
    rule: REPLACEMENT_RULE,
    builtIn: { title: "Built-in preview", description: "bb's file preview." },
  };
  const fileOpenerFilenames: KeyedChoice = {
    ...fileOpeners,
    noun: (keys) => `Files named ${keys.join(", ")}`,
    claimantsByKey: claimantsByMember(entries, "file-opener-filenames"),
    atom: fileOpenerByFilenameAtom,
  };
  const codeFences: KeyedChoice = {
    kind: "keyed",
    noun: (keys) => `${keys.join(", ")} code blocks`,
    description: null,
    claimantsByKey: claimantsByMember(entries, "code-fences"),
    atom: codeFencePicksAtom,
    rule: REPLACEMENT_RULE,
    builtIn: { title: BB_BUILT_IN, description: "bb's code block." },
  };
  const directives: KeyedChoice = {
    kind: "keyed",
    noun: (keys) => `${keys.map((key) => `::${key}`).join(", ")} directives`,
    description: null,
    claimantsByKey: claimantsByMember(entries, "directives"),
    atom: messageDirectivePicksAtom,
    rule: NO_AUTOMATIC_RULE,
    builtIn: {
      title: "Show as text",
      description: "Shows the directive's source text.",
    },
  };

  return {
    slots: slots.filter(
      (slot) => slot.claimants.length + (slot.builtIn === null ? 0 : 1) >= 2,
    ),
    fileOpeners,
    fileOpenerFilenames,
    codeFences,
    directives,
  };
}

export function hasKeyedChoices(choice: KeyedChoice): boolean {
  return choice.claimantsByKey.size > 0;
}

export function PluginSlotChoiceRows() {
  const { slots } = usePluginChoices();
  return slots.map((choice) => (
    <SlotChoiceRow key={choice.label} choice={choice} />
  ));
}

export function FileOpenerChoicesSection() {
  const { fileOpeners, fileOpenerFilenames } = usePluginChoices();
  if (!hasKeyedChoices(fileOpeners) && !hasKeyedChoices(fileOpenerFilenames)) {
    return null;
  }
  return (
    <SettingsSection
      title={FILE_OPENERS_TITLE}
      description="Automatically use matching plugins, or choose a viewer for each file type. Right-click a file link for a one-off choice."
    >
      <div className="space-y-5">
        <KeyedChoiceRows choice={fileOpeners} />
        <KeyedChoiceRows choice={fileOpenerFilenames} />
      </div>
    </SettingsSection>
  );
}

export function MarkdownRendererChoicesSection() {
  const { codeFences, directives } = usePluginChoices();
  if (!hasKeyedChoices(codeFences) && !hasKeyedChoices(directives)) {
    return null;
  }
  return (
    <SettingsSection
      title={MARKDOWN_SETTINGS_TITLE}
      description="Choose how code blocks and directives are rendered in Markdown."
    >
      <div className="space-y-5">
        <KeyedChoiceRows choice={codeFences} />
        <KeyedChoiceRows choice={directives} />
      </div>
    </SettingsSection>
  );
}

function SlotChoiceRow({ choice }: { choice: SlotChoice }) {
  const [value, setValue] = useAtom(choice.atom);
  return (
    <ReplacementProviderSetting
      label={choice.label}
      description={choice.description}
      triggerAriaLabel={choice.label}
      builtIn={choice.builtIn}
      rule={choice.rule}
      slots={choice.claimants}
      value={value}
      onSelect={setValue}
    />
  );
}

function claimantSetKey(claimants: readonly ChoiceClaimant[]): string {
  return claimants.map(replacementProviderKey).join("\n");
}

function KeyedChoiceRows({ choice }: { choice: KeyedChoice }) {
  const [picks, setPicks] = useAtom(choice.atom);
  const groups = new Map<
    string,
    { keys: string[]; claimants: readonly ChoiceClaimant[]; pick: string }
  >();
  for (const [key, claimants] of [...choice.claimantsByKey].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const pick = picks[key] ?? AUTOMATIC_REPLACEMENT_PROVIDER;
    const groupKey = `${claimantSetKey(claimants)}\n${pick}`;
    const group = groups.get(groupKey);
    if (group === undefined) {
      groups.set(groupKey, { keys: [key], claimants, pick });
    } else {
      group.keys.push(key);
    }
  }
  return [...groups.values()].map((group) => {
    const label = choice.noun(group.keys);
    return (
      <ReplacementProviderSetting
        key={group.keys.join(",")}
        label={label}
        description={choice.description}
        triggerAriaLabel={`Plugin for ${label}`}
        builtIn={choice.builtIn}
        rule={
          choice.rule.automatic === "none" && group.claimants.length === 1
            ? { ...choice.rule, automatic: "ranked" }
            : choice.rule
        }
        slots={group.claimants}
        value={group.pick}
        onSelect={(selection) =>
          setPicks((previous) => {
            const next = { ...previous };
            for (const key of group.keys) {
              if (selection === AUTOMATIC_REPLACEMENT_PROVIDER) {
                delete next[key];
              } else {
                next[key] = selection;
              }
            }
            return next;
          })
        }
      />
    );
  });
}
