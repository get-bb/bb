import type { Mermaid } from "mermaid";
import { use, useState } from "react";

import { serializeCodeBlockToMarkdown } from "../../markdown-clipboard";
import { Button } from "@astryxdesign/core/Button";

type MermaidRenderResult =
  | { readonly status: "rendered"; readonly svg: string }
  | {
      readonly status: "error";
      readonly message: string;
      readonly retryable: boolean;
    };

let mermaidModulePromise: Promise<Mermaid> | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();
let nextDiagramId = 0;
const MAX_CACHED_RENDERS = 64;
// Pending renders are never evicted, because use() must get the same promise on
// retry.
const renderCache = new Map<string, Promise<MermaidRenderResult>>();
const settledRenders = new WeakSet<Promise<MermaidRenderResult>>();

function loadMermaid(): Promise<Mermaid> {
  mermaidModulePromise ??= import("mermaid")
    .then((module) => module.default)
    .catch((error: unknown) => {
      mermaidModulePromise = null;
      throw error;
    });
  return mermaidModulePromise;
}

// Mermaid also lazy-loads diagram chunks inside render(); losing the network
// there is worth a retry, unlike a syntax error.
const CHUNK_LOAD_ERROR =
  /dynamically imported module|importing a module script|failed to fetch/i;

async function renderMermaid(
  source: string,
  theme: "light" | "dark",
): Promise<MermaidRenderResult> {
  const id = `mermaid-diagram-${nextDiagramId++}`;
  let mermaid: Mermaid;
  try {
    mermaid = await loadMermaid();
  } catch {
    return {
      status: "error",
      message: "Mermaid failed to load.",
      retryable: true,
    };
  }
  try {
    // initialize() mutates global config, so renders run one at a time.
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      // HTML labels and theme CSS are mounted while Mermaid lays the diagram
      // out, before sanitizing, so diagram directives must not set them.
      secure: [
        "secure",
        "securityLevel",
        "startOnLoad",
        "maxTextSize",
        "suppressErrorRendering",
        "maxEdges",
        "htmlLabels",
        "themeCSS",
      ],
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      theme: theme === "dark" ? "dark" : "default",
      // Mermaid 12's defaults are the ELK layout and its "neo" look; diagrams keep the dagre
      // layout and classic look they were drawn with before.
      layout: "dagre",
      look: "classic",
      fontFamily: getComputedStyle(document.body).fontFamily,
    });
    // do-code: the sanitizer (DOMPurify) loads with the first diagram, not with the page.
    const sanitizer = import("./mermaidSanitize");
    const { svg } = await mermaid.render(id, source);
    const { sanitizeMermaidSvg } = await sanitizer;
    return { status: "rendered", svg: sanitizeMermaidSvg(svg) };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "The diagram could not be rendered.";
    return {
      status: "error",
      message,
      retryable: CHUNK_LOAD_ERROR.test(message),
    };
  } finally {
    document.getElementById(`d${id}`)?.remove();
  }
}

function evictSettledRenders() {
  for (const [key, result] of renderCache) {
    if (renderCache.size <= MAX_CACHED_RENDERS) return;
    if (settledRenders.has(result)) renderCache.delete(key);
  }
}

function mermaidRenderKey(source: string, theme: "light" | "dark") {
  return `${theme}\n${source}`;
}

function mermaidRenderPromise(source: string, theme: "light" | "dark") {
  const key = mermaidRenderKey(source, theme);
  const cached = renderCache.get(key);
  if (cached) {
    renderCache.delete(key);
    renderCache.set(key, cached);
    return cached;
  }
  const result = renderQueue.then(() => renderMermaid(source, theme));
  renderQueue = result;
  void result.then(() => {
    settledRenders.add(result);
    evictSettledRenders();
  });
  renderCache.set(key, result);
  evictSettledRenders();
  return result;
}

let expandedImageUrl: string | null = null;

/**
 * A blob URL, unlike a data URL, passes the desktop connect-src policy that media
 * save and copy actions fetch through.
 */
function mermaidImageUrl(svg: string): string {
  const svgDocument = new DOMParser().parseFromString(svg, "image/svg+xml");
  const element = svgDocument.documentElement;
  const viewBox = element
    .getAttribute("viewBox")
    ?.trim()
    .split(/\s+/)
    .map(Number);
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) {
    element.setAttribute("width", String(viewBox[2]));
    element.setAttribute("height", String(viewBox[3]));
  }
  element.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  element.style.maxWidth = "none";
  // A standalone image inherits nothing from the page, including the text color
  // that HTML labels such as math use.
  const { backgroundColor, color } = getComputedStyle(document.body);
  element.style.backgroundColor = backgroundColor;
  element.style.color = color;
  if (expandedImageUrl) URL.revokeObjectURL(expandedImageUrl);
  expandedImageUrl = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(element)], {
      type: "image/svg+xml",
    }),
  );
  return expandedImageUrl;
}

export function MermaidDiagram({
  source,
  theme,
  onExpand,
}: {
  source: string;
  theme: "light" | "dark";
  onExpand: (imageUrl: string) => void;
}) {
  const [, setAttempt] = useState(0);
  const result = use(mermaidRenderPromise(source.trim(), theme));

  if (result.status === "error") {
    return (
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="m-0 text-xs text-destructive">
            Unable to render diagram: {result.message}
          </p>
          {result.retryable ? (
            <Button
              label="Retry"
              variant="ghost"
              size="sm"
              onClick={() => {
                renderCache.delete(mermaidRenderKey(source.trim(), theme));
                setAttempt((attempt) => attempt + 1);
              }}
            />
          ) : null}
        </div>
        <pre
          data-thread-find-ignore
          className="mt-2 mb-0 overflow-auto font-mono text-xs whitespace-pre-wrap"
        >
          {source}
        </pre>
      </div>
    );
  }

  return (
    <div
      className="chat-markdown-mermaid overflow-x-auto"
      data-markdown-mermaid=""
      data-markdown-copy={serializeCodeBlockToMarkdown(source, "mermaid")}
    >
      <button
        type="button"
        aria-label="Expand diagram"
        className="flex w-full cursor-zoom-in justify-center rounded-md focus-visible:outline-2 focus-visible:outline-ring [&_svg]:h-auto [&_svg]:max-w-full"
        onClick={() => onExpand(mermaidImageUrl(result.svg))}
        dangerouslySetInnerHTML={{ __html: result.svg }}
      />
    </div>
  );
}
