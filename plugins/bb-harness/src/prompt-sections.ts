import type { Context } from "@earendil-works/chord/context";
import type { Api, Message, Model } from "@earendil-works/pi-ai";
import {
  defineDoc,
  defineExtension,
  section,
  SystemEntry,
  wrapSection,
  type Conversation,
  type ConversationId,
  type Extension,
  type Harness,
  type ModelRef,
  type PromptInput,
  type UserInput,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_BUILTINS_SECTION_KEY,
  CODEMODE_NAMESPACES_SECTION_KEY,
  namespaceCatalogOf,
  renderCodemodeSectionsFor,
  type CodeMode,
} from "./code-mode.js";
import { PI_CONTEXT } from "./harness.js";
import {
  splitInstructionSections,
  type InstructionSection,
} from "./system-prompt.js";

export const CORE_SECTION_KEY = "bb-core";
const CORE_EXTENSION_NAME = "bb.prompt-core";
const SECTION_EXTENSION_PREFIX = "bb.prompt-section";

const MID_CONVO_SYSTEM_APIS: ReadonlySet<string> = new Set([
  "anthropic-messages",
  "openai-responses",
  "openai-codex-responses",
  "azure-openai-responses",
  "openai-completions",
  "mistral-conversations",
]);

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function supportsMidConvoSystemMessages(
  model: Model<Api> | undefined,
): boolean {
  if (model === undefined || !MID_CONVO_SYSTEM_APIS.has(model.api)) {
    return false;
  }
  const compat = (
    model as { compat?: { supportsMidConvoSystemMessages?: boolean } }
  ).compat;
  return compat?.supportsMidConvoSystemMessages === true;
}

export type PromptLive = {
  core: string;
  sectionOrder: string[];
  sections: Record<string, string>;
  namespaces: Record<string, string>;
};

export type PromptSnapshot = PromptLive & {
  headId: number | null;
  mode?: CodeMode;
  codemodeBuiltins: string | null;
  codemodeNamespaces: string | null;
};

export type PromptState = {
  live: PromptLive | null;
  frozen: PromptSnapshot | null;
  lastSentCore: string | null;
  lastSentSections: Record<string, string>;
  lastSentNamespaces: Record<string, string>;
};

export const PromptStateDoc = defineDoc<PromptState>({
  kind: "bb.prompt-state",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    live: null,
    frozen: null,
    lastSentCore: null,
    lastSentSections: {},
    lastSentNamespaces: {},
  }),
  checkpointWhen: () => true,
});

export interface EnvironmentDiffInput {
  mode: CodeMode;
  prevCore: string;
  nextCore: string;
  prevSections: Readonly<Record<string, string>>;
  nextSections: Readonly<Record<string, string>>;
  nextSectionOrder: readonly string[];
  prevNamespaces: Readonly<Record<string, string>>;
  nextNamespaces: Readonly<Record<string, string>>;
}

export function formatEnvironmentUpdate(
  diff: EnvironmentDiffInput,
): string | undefined {
  const parts: string[] = [];

  if (diff.prevCore !== diff.nextCore) {
    parts.push(`Updated instructions (core):\n${diff.nextCore}`);
  }

  for (const key of diff.nextSectionOrder) {
    const next = diff.nextSections[key];
    if (next === undefined) {
      continue;
    }
    const prev = diff.prevSections[key];
    if (prev === undefined) {
      parts.push(`Added instructions (${key}):\n${next}`);
    } else if (prev !== next) {
      parts.push(`Updated instructions (${key}):\n${next}`);
    }
  }

  for (const key of Object.keys(diff.prevSections).sort(compareCodePoints)) {
    if (!Object.hasOwn(diff.nextSections, key)) {
      parts.push(
        `Removed instructions (${key}): the earlier "${key}" instructions no longer apply.`,
      );
    }
  }

  if (diff.mode !== "direct") {
    for (const name of Object.keys(diff.nextNamespaces).sort(
      compareCodePoints,
    )) {
      const next = diff.nextNamespaces[name] ?? "";
      const prev = diff.prevNamespaces[name];
      const suffix = next.length > 0 ? `: ${next}` : "";
      if (prev === undefined) {
        parts.push(
          `Added codemode namespace "${name}"${suffix} (discover its tools with api("${name}")).`,
        );
      } else if (prev !== next) {
        parts.push(
          `Updated codemode namespace "${name}"${suffix} (discover its tools with api("${name}")).`,
        );
      }
    }
    for (const name of Object.keys(diff.prevNamespaces).sort(
      compareCodePoints,
    )) {
      if (!Object.hasOwn(diff.nextNamespaces, name)) {
        parts.push(
          `Removed codemode namespace "${name}" (its tools are no longer available).`,
        );
      }
    }
  }

  if (parts.length === 0) {
    return undefined;
  }
  return `<environment-update>\n${parts.join("\n\n")}\n</environment-update>`;
}

export function attachEnvironmentUpdate(
  content: UserInput,
  update: string | undefined,
): UserInput {
  if (update === undefined || update.length === 0) {
    return content;
  }
  if (typeof content === "string") {
    return content.length === 0 ? update : `${update}\n\n${content}`;
  }
  return [{ type: "text", text: update }, ...content];
}

function replaySectionsFromMessages(
  messages: readonly Message[],
): Record<string, string> {
  const shown: Record<string, string> = {};
  for (const message of messages) {
    if (message.role !== "system" || message.sections === undefined) {
      continue;
    }
    for (const [key, value] of Object.entries(message.sections)) {
      if (value === null) {
        delete shown[key];
      } else {
        shown[key] = value;
      }
    }
  }
  return shown;
}

function untagSection(
  key: string,
  rendered: string | undefined,
): string | null {
  if (rendered === undefined) {
    return null;
  }
  const open = `<${key}>\n`;
  const close = `\n</${key}>`;
  return rendered.startsWith(open) && rendered.endsWith(close)
    ? rendered.slice(open.length, -close.length)
    : rendered;
}

function uniqueOrder(
  first: readonly string[],
  second: readonly string[],
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const key of [...first, ...second]) {
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    ordered.push(key);
  }
  return ordered;
}

export interface PreparePromptTurnArgs {
  conversation: Conversation;
  model: ModelRef;
  mode: CodeMode;
  core: string;
  more: string | readonly InstructionSection[];
  toolExtensions: readonly Extension[];
}

export interface PreparedPromptTurn {
  extensions: readonly Extension[];
  environmentUpdate: string | undefined;
}

export interface PromptSectionsArgs {
  harness(): Promise<Harness>;
  resolveModel(ref: ModelRef): Model<Api> | undefined;
  install(extension: Extension): void;
}

export interface PromptSections {
  readonly coreExtension: Extension;
  prepareTurn(args: PreparePromptTurnArgs): Promise<PreparedPromptTurn>;
  restore(harness: Harness, conversationId: ConversationId): Promise<void>;
}

export function createPromptSections(args: PromptSectionsArgs): PromptSections {
  const sectionExtensions = new Map<string, Extension>();

  async function headIdOf(
    conversationId: ConversationId,
    context: Context,
  ): Promise<number | null> {
    const harness = await args.harness();
    const conversation = await harness.conversation(conversationId, context);
    if (conversation === undefined) {
      return null;
    }
    const view = await conversation.context(context);
    return view.head?.id ?? null;
  }

  async function activeFrozen(
    input: PromptInput,
    context: Context,
  ): Promise<{
    state: PromptState | undefined;
    frozen: PromptSnapshot | null;
  }> {
    const state = await input.read.snapshot(
      PromptStateDoc,
      input.conversationId,
      context,
    );
    const frozen = state?.frozen ?? null;
    if (frozen === null) {
      return { state, frozen: null };
    }
    const currentHeadId = await headIdOf(input.conversationId, context);
    return {
      state,
      frozen: currentHeadId === frozen.headId ? frozen : null,
    };
  }

  async function renderSectionValue(
    key: string,
    input: PromptInput,
    context: Context,
  ): Promise<string | undefined> {
    const { state, frozen } = await activeFrozen(input, context);
    if (frozen !== null) {
      return key === CORE_SECTION_KEY ? frozen.core : frozen.sections[key];
    }
    const live = state?.live ?? null;
    if (live === null) {
      return undefined;
    }
    return key === CORE_SECTION_KEY ? live.core : live.sections[key];
  }

  async function renderCodemodeValue(
    key:
      | typeof CODEMODE_BUILTINS_SECTION_KEY
      | typeof CODEMODE_NAMESPACES_SECTION_KEY,
    input: PromptInput,
    renderLive: () => string | undefined | Promise<string | undefined>,
    context: Context,
  ): Promise<string | undefined> {
    const { frozen } = await activeFrozen(input, context);
    if (frozen !== null) {
      const value =
        key === CODEMODE_BUILTINS_SECTION_KEY
          ? frozen.codemodeBuiltins
          : frozen.codemodeNamespaces;
      return value ?? undefined;
    }
    return renderLive();
  }

  function extensionForKey(key: string): Extension {
    const existing = sectionExtensions.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = defineExtension({
      name: `${SECTION_EXTENSION_PREFIX}/${key}`,
      sections: [
        section(
          key,
          (input, context) => renderSectionValue(key, input, context),
          { tag: false },
        ),
      ],
    });
    sectionExtensions.set(key, created);
    args.install(created);
    return created;
  }

  const coreExtension = defineExtension({
    name: CORE_EXTENSION_NAME,
    sections: [
      section(CORE_SECTION_KEY, (input, context) =>
        renderSectionValue(CORE_SECTION_KEY, input, context),
      ),
    ],
    wraps: [
      wrapSection(CODEMODE_BUILTINS_SECTION_KEY, (base) => ({
        ...base,
        render: (input, context) =>
          renderCodemodeValue(
            CODEMODE_BUILTINS_SECTION_KEY,
            input,
            () => base.render(input, context),
            context,
          ),
      })),
      wrapSection(CODEMODE_NAMESPACES_SECTION_KEY, (base) => ({
        ...base,
        render: (input, context) =>
          renderCodemodeValue(
            CODEMODE_NAMESPACES_SECTION_KEY,
            input,
            () => base.render(input, context),
            context,
          ),
      })),
    ],
  });

  return {
    coreExtension,

    async prepareTurn(turn) {
      const split =
        typeof turn.more === "string"
          ? splitInstructionSections(turn.more)
          : turn.more;
      const liveOrder = split.map((entry) => entry.key);
      const liveSections: Record<string, string> = {};
      for (const entry of split) {
        liveSections[entry.key] = entry.content;
      }
      const liveNamespaces =
        turn.mode === "direct" ? {} : namespaceCatalogOf(turn.toolExtensions);
      const live: PromptLive = {
        core: turn.core,
        sectionOrder: liveOrder,
        sections: liveSections,
        namespaces: liveNamespaces,
      };
      const midConvo = supportsMidConvoSystemMessages(
        args.resolveModel(turn.model),
      );
      const harness = await args.harness();
      const [view, previous] = await Promise.all([
        turn.conversation.context(PI_CONTEXT),
        harness.snapshot(PromptStateDoc, turn.conversation.id, PI_CONTEXT),
      ]);
      const currentHeadId = view.head?.id ?? null;
      const hasBaseline = view.entries.some(
        (entry) => SystemEntry.is(entry) && entry.id > (currentHeadId ?? -1),
      );

      let nextState: PromptState;
      let environmentUpdate: string | undefined;
      let selectedKeys: string[];

      if (midConvo) {
        nextState = {
          live,
          frozen: null,
          lastSentCore: turn.core,
          lastSentSections: liveSections,
          lastSentNamespaces: liveNamespaces,
        };
        selectedKeys = liveOrder;
      } else if (
        !hasBaseline ||
        (!previous?.live &&
          Object.hasOwn(
            replaySectionsFromMessages(view.messages),
            "instructions",
          )) ||
        (previous?.frozen !== null &&
          previous?.frozen !== undefined &&
          previous.frozen.mode !== undefined &&
          previous.frozen.mode !== turn.mode)
      ) {
        const codemode = renderCodemodeSectionsFor(
          turn.mode,
          turn.toolExtensions,
        );
        const frozen: PromptSnapshot = {
          headId: currentHeadId,
          mode: turn.mode,
          core: turn.core,
          sectionOrder: liveOrder,
          sections: liveSections,
          codemodeBuiltins: codemode.builtins,
          codemodeNamespaces: codemode.namespaces,
          namespaces: liveNamespaces,
        };
        nextState = {
          live,
          frozen,
          lastSentCore: turn.core,
          lastSentSections: liveSections,
          lastSentNamespaces: liveNamespaces,
        };
        selectedKeys = liveOrder;
      } else if (
        previous?.frozen !== null &&
        previous?.frozen !== undefined &&
        previous.frozen.headId === currentHeadId
      ) {
        const frozen = previous.frozen;
        environmentUpdate = formatEnvironmentUpdate({
          mode: turn.mode,
          prevCore: previous.lastSentCore ?? frozen.core,
          nextCore: turn.core,
          prevSections: previous.lastSentSections,
          nextSections: liveSections,
          nextSectionOrder: liveOrder,
          prevNamespaces: previous.lastSentNamespaces,
          nextNamespaces: liveNamespaces,
        });
        nextState = {
          live,
          frozen,
          lastSentCore: turn.core,
          lastSentSections: liveSections,
          lastSentNamespaces: liveNamespaces,
        };
        selectedKeys = uniqueOrder(frozen.sectionOrder, liveOrder);
      } else {
        const shown = replaySectionsFromMessages(view.messages);
        const baselineSections: Record<string, string> = {};
        for (const [key, value] of Object.entries(shown)) {
          if (
            key === CORE_SECTION_KEY ||
            key === CODEMODE_BUILTINS_SECTION_KEY ||
            key === CODEMODE_NAMESPACES_SECTION_KEY
          ) {
            continue;
          }
          baselineSections[key] = value;
        }
        const baselineOrder = Object.keys(baselineSections);
        const baselineCore =
          untagSection(CORE_SECTION_KEY, shown[CORE_SECTION_KEY]) ??
          previous?.live?.core ??
          turn.core;
        const baselineNamespaces = previous?.live?.namespaces ?? liveNamespaces;
        const frozen: PromptSnapshot = {
          headId: currentHeadId,
          mode: turn.mode,
          core: baselineCore,
          sectionOrder: baselineOrder,
          sections: baselineSections,
          codemodeBuiltins: untagSection(
            CODEMODE_BUILTINS_SECTION_KEY,
            shown[CODEMODE_BUILTINS_SECTION_KEY],
          ),
          codemodeNamespaces: untagSection(
            CODEMODE_NAMESPACES_SECTION_KEY,
            shown[CODEMODE_NAMESPACES_SECTION_KEY],
          ),
          namespaces: baselineNamespaces,
        };
        const prevCore = previous?.lastSentCore ?? baselineCore;
        const prevSections =
          previous !== undefined && previous.live !== null
            ? previous.lastSentSections
            : baselineSections;
        const prevNamespaces =
          previous !== undefined && previous.live !== null
            ? previous.lastSentNamespaces
            : baselineNamespaces;
        environmentUpdate = formatEnvironmentUpdate({
          mode: turn.mode,
          prevCore,
          nextCore: turn.core,
          prevSections,
          nextSections: liveSections,
          nextSectionOrder: liveOrder,
          prevNamespaces,
          nextNamespaces: liveNamespaces,
        });
        nextState = {
          live,
          frozen,
          lastSentCore: turn.core,
          lastSentSections: liveSections,
          lastSentNamespaces: liveNamespaces,
        };
        selectedKeys = uniqueOrder(baselineOrder, liveOrder);
      }

      if (JSON.stringify(previous ?? null) !== JSON.stringify(nextState)) {
        await turn.conversation.commit(async (tx) => {
          const doc = await tx.doc(PromptStateDoc, turn.conversation.id);
          doc.live = nextState.live;
          doc.frozen = nextState.frozen;
          doc.lastSentCore = nextState.lastSentCore;
          doc.lastSentSections = nextState.lastSentSections;
          doc.lastSentNamespaces = nextState.lastSentNamespaces;
        }, PI_CONTEXT);
      }

      return {
        extensions: [coreExtension, ...selectedKeys.map(extensionForKey)],
        environmentUpdate,
      };
    },

    async restore(harness, conversationId) {
      const stored = await harness.snapshot(
        PromptStateDoc,
        conversationId,
        PI_CONTEXT,
      );
      if (stored === undefined) {
        return;
      }
      const keys = uniqueOrder(
        stored.frozen?.sectionOrder ?? [],
        stored.live?.sectionOrder ?? [],
      );
      for (const key of keys) {
        extensionForKey(key);
      }
    },
  };
}
