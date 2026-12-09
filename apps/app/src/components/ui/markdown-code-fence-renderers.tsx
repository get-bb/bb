import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { WideBlockContext } from "./wide-block.js";
import { createPortal } from "react-dom";
import type { Code, Root } from "mdast";
import type {} from "mdast-util-to-hast";
import type {
  ExperimentalCodeFenceRendererProps,
  ExperimentalCodeFenceStatus,
} from "@get-bb/plugin-sdk";
import { visit } from "unist-util-visit";
import { useMeasuredValue } from "@bb/shared-ui/hooks/use-measured-value";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount.js";
import {
  usePluginFrontendLoadFailed,
  usePluginFrontendsSettledOnce,
} from "@/lib/plugin-frontend-boot-state";
import { usePluginDisplayName } from "@/lib/plugin-logos";
import type {
  ExclusiveBootState,
  ReplacementProviderIdentity,
} from "@/lib/plugin-replacement-preference";
import { resolveCodeFenceRendererRegistry } from "@/lib/plugin-slot-resolvers.js";
import type { PluginCodeFenceRendererSlot } from "@/lib/plugin-slots.js";
import {
  measureCodeFenceBox,
  recallCodeFenceBox,
  rememberCodeFenceBox,
  type CodeFenceBox,
} from "./code-fence-box-memory.js";
import {
  closesAnyIndentMarkdownFence,
  parseMarkdownFenceStart,
} from "./markdown-prompt-blockquote-boundaries.js";

const CODE_FENCE_OFFSET_PROPERTY = "dataCodeFenceOffset";
const CODE_FENCE_CLOSED_PROPERTY = "dataCodeFenceClosed";
const MARKDOWN_CONTAINER_PREFIX_PATTERN = /^[ \t>]*/u;
const CODE_FENCE_BOX_SETTLE_MS = 500;

export type CodeFenceRenderer =
  | { status: "ok"; slot: PluginCodeFenceRendererSlot }
  | { status: "loading" }
  | { status: "waiting"; plugin: ReplacementProviderIdentity };

export type CodeFenceRendererRegistry = ReadonlyMap<string, CodeFenceRenderer>;

export interface CodeFenceElementProps {
  "data-code-fence-offset"?: string;
  "data-code-fence-closed"?: string;
}

interface RemarkCodeFenceRenderersFile {
  value: unknown;
}

export function buildCodeFenceRendererRegistry(
  slots: readonly PluginCodeFenceRendererSlot[],
  picks: Readonly<Record<string, string>>,
  boot: ExclusiveBootState,
  remembered: Readonly<Record<string, ReplacementProviderIdentity>>,
): CodeFenceRendererRegistry {
  const registry = new Map<string, CodeFenceRenderer>();
  for (const [language, resolved] of resolveCodeFenceRendererRegistry(
    slots,
    picks,
    boot,
    remembered,
  )) {
    if (resolved.status !== "builtin") registry.set(language, resolved);
  }
  return registry;
}

export function codeFenceRendererWinners(
  registry: CodeFenceRendererRegistry,
): Record<string, ReplacementProviderIdentity> {
  const winners: Record<string, ReplacementProviderIdentity> = {};
  for (const [language, renderer] of registry) {
    if (renderer.status === "ok") {
      winners[language] = {
        pluginId: renderer.slot.pluginId,
        id: renderer.slot.id,
      };
    }
  }
  return winners;
}

function isClosedCodeFence(node: Code, markdownSource: string): boolean {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return false;
  }
  const lines = markdownSource.slice(start, end).split("\n");
  const fence = parseMarkdownFenceStart(lines[0] ?? "");
  const closingLine = lines.at(-1);
  if (fence === null || lines.length < 2 || closingLine === undefined) {
    return false;
  }
  return (
    closesAnyIndentMarkdownFence(
      closingLine.replace(MARKDOWN_CONTAINER_PREFIX_PATTERN, ""),
      fence,
    ) &&
    (node.value === "" || node.value.split("\n").length === lines.length - 2)
  );
}

export function remarkCodeFenceRenderers(args: {
  registry: CodeFenceRendererRegistry;
  sourceOffset: number;
}) {
  const { registry, sourceOffset } = args;
  return (tree: Root, file: RemarkCodeFenceRenderersFile): void => {
    const markdownSource =
      typeof file.value === "string" ? file.value : String(file.value ?? "");
    visit(tree, "code", (node) => {
      const language = node.lang?.toLowerCase();
      const offset = node.position?.start.offset;
      if (
        language === undefined ||
        offset === undefined ||
        !registry.has(language)
      ) {
        return;
      }
      node.data ??= {};
      node.data.hProperties = {
        ...node.data.hProperties,
        [CODE_FENCE_OFFSET_PROPERTY]: String(sourceOffset + offset),
        [CODE_FENCE_CLOSED_PROPERTY]: String(
          isClosedCodeFence(node, markdownSource),
        ),
      };
    });
  };
}

interface CodeFenceBlock {
  closed: boolean;
  code: string;
  language: string;
  original: ReactNode;
}

interface CodeFenceEntry {
  block: CodeFenceBlock | null;
  container: HTMLDivElement;
  offset: number;
  placeholder: HTMLElement | null;
}

interface CodeFenceHost {
  registry: CodeFenceRendererRegistry;
  attach: (offset: number, placeholder: HTMLElement) => void;
  detach: (offset: number, placeholder: HTMLElement) => void;
  update: (offset: number, block: CodeFenceBlock) => void;
}

const CodeFenceHostContext = createContext<CodeFenceHost | null>(null);

export function WithoutCodeFenceRenderers({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <CodeFenceHostContext.Provider value={null}>
      {children}
    </CodeFenceHostContext.Provider>
  );
}

const CodeFenceOriginalContext = createContext<ReactNode>(null);

function CodeFenceOriginal() {
  return <>{useContext(CodeFenceOriginalContext)}</>;
}

function placeCodeFenceContainer(
  parent: HTMLElement,
  container: HTMLDivElement,
): void {
  if (container.parentNode === parent) {
    return;
  }
  if (
    container.isConnected &&
    parent.isConnected &&
    typeof parent.moveBefore === "function"
  ) {
    try {
      parent.moveBefore(container, null);
      return;
    } catch {
      parent.appendChild(container);
      return;
    }
  }
  parent.appendChild(container);
}

export function useCodeFenceLanguages(): CodeFenceRendererRegistry | null {
  const registry = useContext(CodeFenceHostContext)?.registry;
  return registry === undefined || registry.size === 0 ? null : registry;
}

interface CodeFenceRendererHostProps {
  children: ReactNode;
  message: ExperimentalCodeFenceRendererProps["message"];
  registry: CodeFenceRendererRegistry;
  streaming: boolean;
}

function orderCodeFenceEntries(
  entries: ReadonlyMap<number, CodeFenceEntry>,
): CodeFenceEntry[] {
  return [...entries.values()].sort(
    (left, right) => left.offset - right.offset,
  );
}

export function CodeFenceRendererHost({
  children,
  message,
  registry,
  streaming,
}: CodeFenceRendererHostProps) {
  const [entries] = useState(() => new Map<number, CodeFenceEntry>());
  const parkingRef = useRef<HTMLDivElement>(null);
  const [ordered, setOrdered] = useState<readonly CodeFenceEntry[]>([]);

  const host = useMemo((): CodeFenceHost => {
    const rerender = () => setOrdered(orderCodeFenceEntries(entries));
    return {
      registry,
      attach(offset, placeholder) {
        let entry = entries.get(offset);
        if (entry === undefined) {
          entry = {
            block: null,
            container: document.createElement("div"),
            offset,
            placeholder,
          };
          entries.set(offset, entry);
        } else {
          entry.placeholder = placeholder;
        }
        placeCodeFenceContainer(placeholder, entry.container);
      },
      detach(offset, placeholder) {
        const entry = entries.get(offset);
        if (entry === undefined || entry.placeholder !== placeholder) {
          return;
        }
        entry.placeholder = null;
        if (parkingRef.current !== null) {
          placeCodeFenceContainer(parkingRef.current, entry.container);
        }
        queueMicrotask(() => {
          if (entry.placeholder !== null || entries.get(offset) !== entry) {
            return;
          }
          entry.container.remove();
          entries.delete(offset);
          rerender();
        });
      },
      update(offset, block) {
        const entry = entries.get(offset);
        if (entry === undefined) {
          return;
        }
        const previous = entry.block;
        entry.block = block;
        if (
          previous === null ||
          previous.code !== block.code ||
          previous.closed !== block.closed ||
          previous.language !== block.language
        ) {
          rerender();
        }
      },
    };
  }, [entries, registry]);

  const ordinals = new Map<string, number>();
  const mounts: ReactNode[] = [];
  for (const entry of ordered) {
    const { block } = entry;
    if (block === null) {
      continue;
    }
    const index = ordinals.get(block.language) ?? 0;
    ordinals.set(block.language, index + 1);
    const renderer = registry.get(block.language);
    mounts.push(
      createPortal(
        <CodeFenceOriginalContext.Provider value={block.original}>
          {renderer === undefined ? (
            <CodeFenceOriginal />
          ) : renderer.status === "loading" ? (
            <CodeFenceLoading
              container={entry.container}
              messageId={message.id}
              offset={entry.offset}
            />
          ) : renderer.status === "waiting" ? (
            <CodeFenceWaiting
              container={entry.container}
              messageId={message.id}
              offset={entry.offset}
              pluginId={renderer.plugin.pluginId}
            />
          ) : (
            <>
              <CodeFenceMount
                code={block.code}
                index={index}
                language={block.language}
                message={message}
                slot={renderer.slot}
                status={
                  block.closed ? "closed" : streaming ? "streaming" : "unclosed"
                }
              />
              {block.closed && !streaming ? (
                <CodeFenceBoxRecorder
                  container={entry.container}
                  messageId={message.id}
                  offset={entry.offset}
                />
              ) : null}
            </>
          )}
        </CodeFenceOriginalContext.Provider>,
        entry.container,
        String(entry.offset),
      ),
    );
  }

  return (
    <CodeFenceHostContext.Provider value={host}>
      {children}
      {mounts.length === 0 ? null : (
        <div ref={parkingRef} hidden data-code-fence-parking="" />
      )}
      <WideBlockContext.Provider value>{mounts}</WideBlockContext.Provider>
    </CodeFenceHostContext.Provider>
  );
}

interface CodeFenceBoxProps {
  container: HTMLDivElement;
  messageId: string;
  offset: number;
}

function readBlockWidth(element: HTMLElement): number {
  return element.getBoundingClientRect().width;
}

function useRecalledCodeFenceBox({
  container,
  messageId,
  offset,
}: CodeFenceBoxProps): CodeFenceBox | null {
  const width = useMeasuredValue(container, readBlockWidth, null);
  return width === null ? null : recallCodeFenceBox(messageId, offset, width);
}

function CodeFenceReservedBox({
  box,
  children,
}: {
  box: CodeFenceBox;
  children: ReactNode;
}) {
  return (
    <div
      data-code-fence-reserved=""
      className="flex flex-col overflow-hidden"
      style={{
        height: box.height,
        marginTop: box.marginTop,
        marginBottom: box.marginBottom,
      }}
    >
      {children}
    </div>
  );
}

function CodeFenceLoading(props: CodeFenceBoxProps) {
  const box = useRecalledCodeFenceBox(props);
  if (box === null) {
    return <CodeFenceOriginal />;
  }
  return (
    <CodeFenceReservedBox box={box}>
      <Skeleton className="size-full rounded-lg" />
    </CodeFenceReservedBox>
  );
}

function CodeFenceWaiting({
  pluginId,
  ...boxProps
}: CodeFenceBoxProps & { pluginId: string }) {
  const settledOnce = usePluginFrontendsSettledOnce();
  const loadFailed = usePluginFrontendLoadFailed();
  const pluginName = usePluginDisplayName(pluginId);
  const box = useRecalledCodeFenceBox(boxProps);
  if (settledOnce && !loadFailed) {
    return <CodeFenceOriginal />;
  }
  const status = (
    <p
      role="status"
      className="-mt-1 mb-3 shrink-0 text-xs text-muted-foreground"
    >
      {settledOnce
        ? `${pluginName} didn't load.`
        : `Waiting for ${pluginName} to load.`}
    </p>
  );
  if (box === null || settledOnce) {
    return (
      <div data-code-fence-waiting="">
        <CodeFenceOriginal />
        {status}
      </div>
    );
  }
  return (
    <CodeFenceReservedBox box={box}>
      <div data-code-fence-waiting="" className="min-h-0 overflow-y-auto">
        <CodeFenceOriginal />
      </div>
      {status}
      <Skeleton className="min-h-0 flex-1 rounded-lg" />
    </CodeFenceReservedBox>
  );
}

function CodeFenceBoxRecorder({
  container,
  messageId,
  offset,
}: CodeFenceBoxProps) {
  useEffect(() => {
    let settling: CodeFenceBox | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      if (settling === null) return;
      rememberCodeFenceBox(messageId, offset, settling);
      settling = null;
    };
    const stop = observeSharedResize(container, {
      read: () =>
        container.parentElement === null
          ? null
          : measureCodeFenceBox(container.parentElement),
      write: (box) => {
        if (box === null) return;
        settling = box;
        clearTimeout(timer);
        timer = setTimeout(save, CODE_FENCE_BOX_SETTLE_MS);
      },
    });
    return () => {
      stop();
      save();
    };
  }, [container, messageId, offset]);
  return null;
}

interface CodeFenceMountProps {
  code: string;
  index: number;
  language: string;
  message: ExperimentalCodeFenceRendererProps["message"];
  slot: PluginCodeFenceRendererSlot;
  status: ExperimentalCodeFenceStatus;
}

const CodeFenceMount = memo(function CodeFenceMount({
  code,
  index,
  language,
  message,
  slot,
  status,
}: CodeFenceMountProps) {
  const Component = slot.component;
  return (
    <PluginSlotMount
      key={`${slot.pluginId}/${slot.id}/${slot.generation}`}
      pluginId={slot.pluginId}
      slotKind="codeFenceRenderer"
      slotId={slot.id}
      instanceId={`${message.id}#${language}#${index}`}
      crashResetKey={`${status}\n${code}`}
      crashFallback={<CodeFenceOriginal />}
    >
      <Component
        code={code}
        language={language}
        status={status}
        index={index}
        message={message}
        Original={CodeFenceOriginal}
      />
    </PluginSlotMount>
  );
});

interface CodeFencePlaceholderProps {
  closed: boolean;
  code: string;
  language: string;
  offset: number;
  original: ReactNode;
}

export function CodeFencePlaceholder({
  closed,
  code,
  language,
  offset,
  original,
}: CodeFencePlaceholderProps) {
  const host = useContext(CodeFenceHostContext);
  const elementRef = useRef<HTMLDivElement>(null);
  const claimed = host !== null && host.registry.has(language);

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (host === null || !claimed || element === null) {
      return;
    }
    host.attach(offset, element);
    return () => {
      host.detach(offset, element);
    };
  }, [host, claimed, offset]);

  useLayoutEffect(() => {
    if (host !== null && claimed) {
      host.update(offset, { closed, code, language, original });
    }
  });

  if (!claimed) {
    return original;
  }
  return <div ref={elementRef} data-code-fence-placeholder="" />;
}

const CodeFenceRendererRegistryContext =
  createContext<CodeFenceRendererRegistry | null>(null);

export function CodeFenceRendererRegistryProvider({
  registry,
  children,
}: {
  registry: CodeFenceRendererRegistry;
  children: ReactNode;
}) {
  return (
    <CodeFenceRendererRegistryContext.Provider value={registry}>
      {children}
    </CodeFenceRendererRegistryContext.Provider>
  );
}

export function useCodeFenceRendererRegistry(): CodeFenceRendererRegistry | null {
  return useContext(CodeFenceRendererRegistryContext);
}
