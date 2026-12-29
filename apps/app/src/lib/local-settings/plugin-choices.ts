import type { WritableAtom } from "jotai";
import type { SetStateAction } from "react";
import { THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import type {
  LocalOption,
  PluginChoice,
} from "@get-bb/plugin-sdk/internal/graph-types";
import {
  diffRendererProviderAtom,
  sourceCodeRendererProviderAtom,
} from "@/components/code/codeRendererProvider";
import { threadHeaderTitleProviderAtom } from "@/components/plugin/PluginThreadHeaderTitle";
import { threadRailOutlineProviderAtom } from "@/components/plugin/thread-rail-outline-pick";
import { composerRendererProviderAtom } from "@/components/promptbox/composer-provider";
import { sidebarNavigationProviderAtom } from "@/components/sidebar/sidebarNavigationProvider";
import { threadListProviderAtom } from "@/components/sidebar/threadListProvider";
import { terminalRendererProviderAtom } from "@/components/thread/terminal/terminal-renderer";
import {
  fileOpenerByFilenameAtom,
  fileOpenerPreferenceAtom,
} from "@/lib/file-opener-preference";
import {
  codeFencePicksAtom,
  messageDirectivePicksAtom,
  pluginPartPickAtom,
  pluginPartPicksAtom,
} from "@/lib/plugin-choice-picks";
import { getPluginDisplayName, pluginLogoStore } from "@/lib/plugin-logos";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  BUILT_IN_REPLACEMENT_PROVIDER,
  effectiveReplacementPreference,
  findAutomaticReplacement,
  NO_AUTOMATIC_RULE,
  PLUGIN_ONLY_RULE,
  replacementProviderKey,
  REPLACEMENT_RULE,
  type ExclusiveRule,
} from "@/lib/plugin-replacement-preference";
import {
  bbPluginIdStore,
  getPluginSlotSnapshot,
  subscribePluginSlots,
  type PluginSlotSnapshot,
} from "@/lib/plugin-slots";
import {
  uiServiceChoicesAtom,
  uiServiceProviderKey,
  type UiServiceChoice,
} from "@/lib/plugin-ui-service-choices";
import { derive, ofAtom, type JotaiStore } from "./observables";

interface ChoiceClaimant {
  pluginId: string;
  id: string;
  title: string;
  description?: string;
}

type StringPickAtom = WritableAtom<string, [SetStateAction<string>], void>;
type PickMapAtom = WritableAtom<
  Readonly<Record<string, string>>,
  [SetStateAction<Readonly<Record<string, string>>>],
  void
>;

interface BuiltInChoice {
  title: string;
  description: string;
}

interface SlotChoice {
  label: string;
  description: string;
  claimants: readonly ChoiceClaimant[];
  atom: StringPickAtom;
  rule: ExclusiveRule;
  builtIn: BuiltInChoice | null;
}

interface KeyedChoice {
  id: string;
  group: PluginChoice["group"];
  noun: (keys: readonly string[]) => string;
  claimantsByKey: ReadonlyMap<string, readonly ChoiceClaimant[]>;
  atom: PickMapAtom;
  rule: ExclusiveRule;
  builtIn: BuiltInChoice | null;
}

const BB_BUILT_IN = "bb (built-in)";

function groupByKey<Registration extends { pluginId: string; id: string }>(
  registrations: readonly Registration[],
  keysOf: (registration: Registration) => readonly string[],
  titleOf: (registration: Registration, key: string) => ChoiceClaimant,
): ReadonlyMap<string, readonly ChoiceClaimant[]> {
  const grouped = new Map<string, ChoiceClaimant[]>();
  for (const registration of registrations) {
    for (const key of keysOf(registration)) {
      const claimants = grouped.get(key) ?? [];
      claimants.push(titleOf(registration, key));
      grouped.set(key, claimants);
    }
  }
  return grouped;
}

function slotChoices(registered: PluginSlotSnapshot): readonly SlotChoice[] {
  const parts = registered.appSlots.flatMap((part): SlotChoice[] => {
    if (part.kind !== "outlet" || part.replaceable === undefined) return [];
    const target = `${part.owner ?? part.pluginId}:${part.id}`;
    const owner = getPluginDisplayName(part.pluginId);
    const { title, description } = part.replaceable;
    return [
      {
        label: `${owner}: ${title}`,
        description: description ?? `A part of ${owner}.`,
        claimants: registered.appSlots.flatMap((slot) =>
          slot.kind === "contribution" && slot.target === target
            ? [
                {
                  pluginId: slot.pluginId,
                  id: slot.id,
                  title: slot.title ?? getPluginDisplayName(slot.pluginId),
                  ...(slot.description !== undefined && {
                    description: slot.description,
                  }),
                },
              ]
            : [],
        ),
        atom: pluginPartPickAtom(target),
        rule: REPLACEMENT_RULE,
        builtIn: {
          title: `${owner} (original)`,
          description: `The one that comes with ${owner}.`,
        },
      },
    ];
  });

  const slots: SlotChoice[] = [
    {
      label: "Navigation",
      description:
        "What draws New thread, Plugins, Skills, and plugin pages in the sidebar.",
      claimants: registered.experimentalSidebarNavigations,
      atom: sidebarNavigationProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      label: "Sidebar thread list",
      description: "Which plugin draws your threads in the sidebar.",
      claimants: registered.threadLists,
      atom: threadListProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      label: "Source code",
      description: "Source files in the file preview and plugin views.",
      claimants: registered.sourceCodeRenderers,
      atom: sourceCodeRendererProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "Syntax highlighting and gutters from the bb code theme.",
      },
    },
    {
      label: "Diffs",
      description: "File diffs in threads, the diff panel, and plugin views.",
      claimants: registered.diffRenderers,
      atom: diffRendererProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "Unified and split diffs from the bb code theme.",
      },
    },
    {
      label: "Terminal",
      description: "The inside of each terminal: its text, colors and search.",
      claimants: registered.terminalRenderers,
      atom: terminalRendererProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      label: "Composer",
      description:
        "The prompt box in threads, the New thread screen, and message editors.",
      claimants: registered.composers,
      atom: composerRendererProviderAtom,
      rule: PLUGIN_ONLY_RULE,
      builtIn: null,
    },
    {
      label: "Thread header title",
      description: "The thread title at the top of a thread.",
      claimants: registered.threadHeaderTitles.map((slot) => ({
        pluginId: slot.pluginId,
        id: slot.id,
        title: getPluginDisplayName(slot.pluginId),
      })),
      atom: threadHeaderTitleProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "The thread's name, renamed in place.",
      },
    },
    {
      label: "Thread outline",
      description: "The outline of your messages beside a thread.",
      claimants: registered.threadRailOutlines
        .filter(({ pluginId }) => pluginId !== THREAD_PAGE_PLUGIN_ID)
        .map((slot) => ({
          pluginId: slot.pluginId,
          id: slot.id,
          title: getPluginDisplayName(slot.pluginId),
        })),
      atom: threadRailOutlineProviderAtom,
      rule: REPLACEMENT_RULE,
      builtIn: {
        title: BB_BUILT_IN,
        description: "A rail of your messages that jumps to each one.",
      },
    },
    ...parts,
  ];

  return slots.filter(
    (slot) => slot.claimants.length + (slot.builtIn === null ? 0 : 1) >= 2,
  );
}

function keyedChoices(registered: PluginSlotSnapshot): readonly KeyedChoice[] {
  const fileOpeners: KeyedChoice = {
    id: "fileOpener.extension",
    group: "fileOpeners",
    noun: (keys) => `${keys.map((key) => `.${key}`).join(", ")} files`,
    claimantsByKey: groupByKey(
      registered.fileOpeners,
      (opener) => opener.extensions,
      (opener) => opener,
    ),
    atom: fileOpenerPreferenceAtom,
    rule: REPLACEMENT_RULE,
    builtIn: { title: "Built-in preview", description: "bb's file preview." },
  };
  const fileOpenerFilenames: KeyedChoice = {
    ...fileOpeners,
    id: "fileOpener.filename",
    noun: (keys) => `Files named ${keys.join(", ")}`,
    claimantsByKey: groupByKey(
      registered.fileOpeners,
      (opener) => opener.filenames,
      (opener) => opener,
    ),
    atom: fileOpenerByFilenameAtom,
  };
  const codeFences: KeyedChoice = {
    id: "codeFence",
    group: "markdown",
    noun: (keys) => `${keys.join(", ")} code blocks`,
    claimantsByKey: groupByKey(
      registered.codeFenceRenderers,
      (renderer) => renderer.languages,
      (renderer) => ({
        pluginId: renderer.pluginId,
        id: renderer.id,
        title: getPluginDisplayName(renderer.pluginId),
      }),
    ),
    atom: codeFencePicksAtom,
    rule: REPLACEMENT_RULE,
    builtIn: { title: BB_BUILT_IN, description: "bb's code block." },
  };
  const directives: KeyedChoice = {
    id: "directive",
    group: "markdown",
    noun: (keys) => `${keys.map((key) => `::${key}`).join(", ")} directives`,
    claimantsByKey: groupByKey(
      registered.messageDirectives,
      (directive) => [directive.id],
      (directive) => ({
        pluginId: directive.pluginId,
        id: directive.id,
        title: getPluginDisplayName(directive.pluginId),
      }),
    ),
    atom: messageDirectivePicksAtom,
    rule: NO_AUTOMATIC_RULE,
    builtIn: {
      title: "Show as text",
      description: "Shows the directive's source text.",
    },
  };

  return [fileOpeners, fileOpenerFilenames, codeFences, directives];
}

function replacementOptions({
  builtIn,
  rule,
  slots,
  value,
  bbPluginIds,
}: {
  builtIn: BuiltInChoice | null;
  rule: ExclusiveRule;
  slots: readonly ChoiceClaimant[];
  value: string;
  bbPluginIds: ReadonlySet<string>;
}): Pick<PluginChoice, "options" | "selected"> {
  const isBundled = (slot: ChoiceClaimant) => bbPluginIds.has(slot.pluginId);
  const automaticProvider =
    rule.automatic === "ranked"
      ? findAutomaticReplacement(slots, bbPluginIds)
      : undefined;
  const automaticOption: LocalOption =
    rule.automatic === "none"
      ? {
          key: AUTOMATIC_REPLACEMENT_PROVIDER,
          title: "Not chosen",
          description:
            "Shows a plugin picker in the message, with the directive text, until you pick a plugin.",
        }
      : {
          key: AUTOMATIC_REPLACEMENT_PROVIDER,
          title: "Automatic",
          description:
            automaticProvider === undefined
              ? `Chooses ${builtIn?.title ?? "bb"}.`
              : `Chooses ${automaticProvider.title} (${
                  isBundled(automaticProvider)
                    ? "from bb"
                    : automaticProvider.pluginId
                }).`,
        };
  const sharedTitles = new Set(
    slots
      .filter((slot, index) =>
        slots.some(
          (other, otherIndex) =>
            otherIndex !== index && other.title === slot.title,
        ),
      )
      .map((slot) => slot.title),
  );
  const titleOf = (slot: ChoiceClaimant) =>
    sharedTitles.has(slot.title)
      ? `${slot.title} (${slot.pluginId})`
      : slot.title;
  const optionFor = (slot: ChoiceClaimant): LocalOption =>
    isBundled(slot)
      ? {
          key: replacementProviderKey(slot),
          title: `${titleOf(slot)} (from bb)`,
          description: slot.description ?? `From the ${slot.pluginId} plugin.`,
        }
      : {
          key: replacementProviderKey(slot),
          title: titleOf(slot),
          description:
            slot.description === undefined
              ? `From the ${slot.pluginId} plugin.`
              : `${slot.pluginId} plugin. ${slot.description}`,
        };
  const options = [
    automaticOption,
    ...slots.filter((slot) => !isBundled(slot)).map(optionFor),
    ...slots.filter(isBundled).map(optionFor),
    ...(rule.builtin && builtIn !== null
      ? [{ key: BUILT_IN_REPLACEMENT_PROVIDER, ...builtIn }]
      : []),
  ];
  const selected = effectiveReplacementPreference(slots, value, rule);
  return {
    options,
    selected: options.some((option) => option.key === selected)
      ? selected
      : AUTOMATIC_REPLACEMENT_PROVIDER,
  };
}

function uiServiceOptions(
  { service, owner, providers }: UiServiceChoice,
  value: string,
): Pick<PluginChoice, "label" | "options" | "selected"> {
  const automatic: LocalOption = {
    key: AUTOMATIC_REPLACEMENT_PROVIDER,
    title: "Automatic",
    description: providers.includes(owner)
      ? `Uses ${getPluginDisplayName(owner)}.`
      : "Not chosen yet. What needs it waits.",
  };
  const options = [
    automatic,
    ...providers.map((pluginId) => ({
      key: uiServiceProviderKey(pluginId, service),
      title: getPluginDisplayName(pluginId),
      description: `From the ${pluginId} plugin.`,
    })),
  ];
  const label = `${getPluginDisplayName(owner)}: ${service}`;
  return {
    label,
    options,
    selected: options.some(({ key }) => key === value)
      ? value
      : AUTOMATIC_REPLACEMENT_PROVIDER,
  };
}

function claimantSetKey(claimants: readonly ChoiceClaimant[]): string {
  return claimants.map(replacementProviderKey).join("\n");
}

function groupKeys(
  choice: KeyedChoice,
  picks: Readonly<Record<string, string>>,
) {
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
  return [...groups.values()];
}

function pickForAll(
  picks: Readonly<Record<string, string>>,
  keys: readonly string[],
  option: string,
): Readonly<Record<string, string>> {
  const others = Object.fromEntries(
    Object.entries(picks).filter(([key]) => !keys.includes(key)),
  );
  return option === AUTOMATIC_REPLACEMENT_PROVIDER
    ? others
    : { ...others, ...Object.fromEntries(keys.map((key) => [key, option])) };
}

interface ChoiceRow {
  readonly row: PluginChoice;
  readonly choose: (option: string) => void;
}

function choiceRows(store: JotaiStore): readonly ChoiceRow[] {
  const registered = getPluginSlotSnapshot();
  const bbPluginIds = bbPluginIdStore.getSnapshot();
  return [
    ...slotChoices(registered).map((choice): ChoiceRow => ({
      row: {
        id: `slot:${choice.label}`,
        group: "interface",
        label: choice.label,
        description: choice.description,
        menuLabel: choice.label,
        ...replacementOptions({
          builtIn: choice.builtIn,
          rule: choice.rule,
          slots: choice.claimants,
          value: store.get(choice.atom),
          bbPluginIds,
        }),
      },
      choose: (option) => store.set(choice.atom, option),
    })),
    ...store.get(uiServiceChoicesAtom).map((choice): ChoiceRow => {
      const pickAtom = pluginPartPickAtom(choice.service);
      const options = uiServiceOptions(choice, store.get(pickAtom));
      return {
        row: {
          id: `service:${choice.service}`,
          group: "interface",
          description: `Which plugin provides the UI service ${choice.service}.`,
          menuLabel: options.label,
          ...options,
        },
        choose: (option) => store.set(pickAtom, option),
      };
    }),
    ...keyedChoices(registered).flatMap((choice) =>
      groupKeys(choice, store.get(choice.atom)).map(
        ({ keys, claimants, pick }): ChoiceRow => {
          const label = choice.noun(keys);
          return {
            row: {
              id: `${choice.id}:${keys.join(",")}`,
              group: choice.group,
              label,
              description: null,
              menuLabel: `Plugin for ${label}`,
              ...replacementOptions({
                builtIn: choice.builtIn,
                rule:
                  choice.rule.automatic === "none" && claimants.length === 1
                    ? { ...choice.rule, automatic: "ranked" }
                    : choice.rule,
                slots: claimants,
                value: pick,
                bbPluginIds,
              }),
            },
            choose: (option) =>
              store.set(choice.atom, (picks) =>
                pickForAll(picks, keys, option),
              ),
          };
        },
      ),
    ),
  ];
}

export function createPluginChoices(store: JotaiStore) {
  const rows = derive(
    [
      { getSnapshot: getPluginSlotSnapshot, subscribe: subscribePluginSlots },
      bbPluginIdStore,
      pluginLogoStore,
      ...[
        composerRendererProviderAtom,
        diffRendererProviderAtom,
        sidebarNavigationProviderAtom,
        sourceCodeRendererProviderAtom,
        terminalRendererProviderAtom,
        threadHeaderTitleProviderAtom,
        threadListProviderAtom,
        threadRailOutlineProviderAtom,
        uiServiceChoicesAtom,
        codeFencePicksAtom,
        fileOpenerByFilenameAtom,
        fileOpenerPreferenceAtom,
        messageDirectivePicksAtom,
        pluginPartPicksAtom,
      ].map((atom) => ofAtom<unknown>(store, atom)),
    ],
    () => choiceRows(store).map(({ row }) => row),
  );
  return {
    rows,
    choose(id: string, option: string): void {
      choiceRows(store)
        .find(({ row }) => row.id === id)
        ?.choose(option);
    },
  };
}
