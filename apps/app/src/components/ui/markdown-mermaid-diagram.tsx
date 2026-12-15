import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type Ref,
} from "react";
import type { Mermaid, MermaidConfig } from "mermaid";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Button } from "@bb/shared-ui/button";
import { useCopiedFeedback } from "@bb/shared-ui/copy-button";
import { Icon } from "@bb/shared-ui/icon";
import { copyPngToClipboardWithToast } from "@/lib/clipboard";
import {
  opaqueColorLuminance,
  resolveElementBackgroundColor,
  toSrgbColor,
} from "@/lib/color";
import { MermaidCopyMenu } from "./markdown-mermaid-copy-menu.js";
import { loadMermaid } from "./markdown-mermaid-loader.js";
import { rasterizeSvgToPng } from "./markdown-mermaid-image.js";
import {
  buildMermaidRenderCacheKey,
  MERMAID_SOURCE_RENDER_DEBOUNCE_MS,
  observeMermaidViewportEntry,
  peekMermaidRenderCache,
  readMermaidRenderCache,
  storeMermaidRenderCache,
  type RenderedMermaidDiagram,
} from "./markdown-mermaid-render-cache.js";
import { useAppThemeEpoch } from "@/hooks/useAppTheme";
import type { Theme } from "@/hooks/useTheme";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  createPanZoomTransform,
  usePanZoom,
  type PanZoomScaleLimits,
} from "./pan-zoom.js";

interface MarkdownMermaidDiagramProps {
  preferredTheme: Theme;
  source: string;
}

interface MermaidThemePalette {
  actorBorder: string;
  actorBkg: string;
  actorTextColor: string;
  background: string;
  clusterBkg: string;
  clusterBorder: string;
  edgeLabelBackground: string;
  labelBoxBkgColor: string;
  labelBoxBorderColor: string;
  labelTextColor: string;
  lineColor: string;
  loopTextColor: string;
  mainBkg: string;
  nodeBorder: string;
  noteBkgColor: string;
  noteBorderColor: string;
  noteTextColor: string;
  primaryBorderColor: string;
  primaryColor: string;
  primaryTextColor: string;
  secondaryBorderColor: string;
  secondaryColor: string;
  secondaryTextColor: string;
  signalColor: string;
  signalTextColor: string;
  tertiaryBorderColor: string;
  tertiaryColor: string;
  tertiaryTextColor: string;
  textColor: string;
}

type MermaidDiagramOpenChangeHandler = (open: boolean) => void;
type MermaidDiagramDisplayMode = "preview" | "source";

interface MermaidDiagramDialogProps {
  copied: boolean;
  diagram: RenderedMermaidDiagram;
  markCopied: () => void;
  onCopyPng: (backgroundHost?: Element | null) => Promise<void>;
  onOpenChange: MermaidDiagramOpenChangeHandler;
  open: boolean;
  source: string;
}

type MermaidRenderState =
  | { kind: "loading" }
  | { kind: "rendered"; diagram: RenderedMermaidDiagram }
  | { kind: "source" };

type MermaidTheme = NonNullable<MermaidConfig["theme"]>;
type MermaidDiagramContainerProps = ComponentPropsWithoutRef<"div"> & {
  ref?: Ref<HTMLDivElement>;
};

const MERMAID_THEME: MermaidTheme = "base";
const MERMAID_RENDER_ID_PREFIX = "bb-mermaid";
const MERMAID_RENDER_ID_SAFE_CHARACTER_PATTERN = /[^a-zA-Z0-9_-]/gu;
const MERMAID_DIAGRAM_SCALE_LIMITS: PanZoomScaleLimits = { max: 4, min: 0.5 };
const MERMAID_DIAGRAM_SCALE_STEP = 0.25;

const MERMAID_TOKEN = {
  nodeFill: "--secondary",
  altFill: "--muted",
  tertiaryFill: "--accent",
  border: "--border",
  text: "--foreground",
  line: "--primary",
  background: "--background",
} as const;

function applyMermaidLabelContrast(svg: string): string {
  const temp = document.createElement("div");
  temp.style.position = "absolute";
  temp.style.left = "-10000px";
  temp.style.top = "0";
  temp.style.visibility = "hidden";
  temp.style.pointerEvents = "none";
  temp.setAttribute("aria-hidden", "true");
  document.body.appendChild(temp);
  try {
    temp.innerHTML = svg;
    improveFlowchartLabelContrast(temp);
    return temp.innerHTML;
  } finally {
    temp.remove();
  }
}

function improveFlowchartLabelContrast(container: HTMLDivElement) {
  const flowchart = container.querySelector(
    'svg[aria-roledescription="flowchart-v2"]',
  );
  if (!flowchart) return;

  const adjustments: {
    style: CSSStyleDeclaration;
    property: "color" | "fill";
    color: "black" | "white";
  }[] = [];
  for (const group of flowchart.querySelectorAll("g.node, g.cluster")) {
    const shape = group.querySelector<SVGElement>(
      group.classList.contains("cluster")
        ? ":scope > rect[style]"
        : ".label-container[style]",
    );
    if (!shape?.style.fill) continue;

    const label =
      group.querySelector<HTMLElement>("foreignObject .nodeLabel") ??
      group.querySelector<SVGTextElement>(":is(.label, .cluster-label) text");
    if (!label) continue;
    const property = label instanceof HTMLElement ? "color" : "fill";
    if (label.style.getPropertyValue(property)) continue;

    const shapeStyle = getComputedStyle(shape);
    if (shapeStyle.fillOpacity && Number(shapeStyle.fillOpacity) !== 1)
      continue;
    const background = opaqueColorLuminance(shapeStyle.fill);
    const foreground = opaqueColorLuminance(
      getComputedStyle(label).getPropertyValue(property),
    );
    if (background === null || foreground === null) continue;

    const contrast =
      (Math.max(background, foreground) + 0.05) /
      (Math.min(background, foreground) + 0.05);
    if (contrast < 4.5) {
      const blackContrast = (background + 0.05) / 0.05;
      const whiteContrast = 1.05 / (background + 0.05);
      adjustments.push({
        style: label.style,
        property,
        color: blackContrast >= whiteContrast ? "black" : "white",
      });
    }
  }
  for (const { style, property, color } of adjustments) {
    style.setProperty(property, color);
  }
}

function resolveThemeColor(probe: HTMLElement, varName: string): string {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(varName)
    .trim();
  probe.style.color = raw || "currentColor";
  return toSrgbColor(getComputedStyle(probe).color);
}

function resolveMermaidThemePalette(): MermaidThemePalette {
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body.appendChild(probe);
  const get = (name: string) => resolveThemeColor(probe, name);
  const palette: MermaidThemePalette = {
    actorBkg: get(MERMAID_TOKEN.nodeFill),
    actorBorder: get(MERMAID_TOKEN.border),
    actorTextColor: get(MERMAID_TOKEN.text),
    background: get(MERMAID_TOKEN.background),
    clusterBkg: get(MERMAID_TOKEN.altFill),
    clusterBorder: get(MERMAID_TOKEN.border),
    edgeLabelBackground: get(MERMAID_TOKEN.background),
    labelBoxBkgColor: get(MERMAID_TOKEN.nodeFill),
    labelBoxBorderColor: get(MERMAID_TOKEN.border),
    labelTextColor: get(MERMAID_TOKEN.text),
    lineColor: get(MERMAID_TOKEN.line),
    loopTextColor: get(MERMAID_TOKEN.text),
    mainBkg: get(MERMAID_TOKEN.nodeFill),
    nodeBorder: get(MERMAID_TOKEN.border),
    noteBkgColor: get(MERMAID_TOKEN.altFill),
    noteBorderColor: get(MERMAID_TOKEN.border),
    noteTextColor: get(MERMAID_TOKEN.text),
    primaryBorderColor: get(MERMAID_TOKEN.border),
    primaryColor: get(MERMAID_TOKEN.nodeFill),
    primaryTextColor: get(MERMAID_TOKEN.text),
    secondaryBorderColor: get(MERMAID_TOKEN.border),
    secondaryColor: get(MERMAID_TOKEN.altFill),
    secondaryTextColor: get(MERMAID_TOKEN.text),
    signalColor: get(MERMAID_TOKEN.line),
    signalTextColor: get(MERMAID_TOKEN.text),
    tertiaryBorderColor: get(MERMAID_TOKEN.border),
    tertiaryColor: get(MERMAID_TOKEN.tertiaryFill),
    tertiaryTextColor: get(MERMAID_TOKEN.text),
    textColor: get(MERMAID_TOKEN.text),
  };
  probe.remove();
  return palette;
}

function mermaidLayoutForDiagramType(diagramType: string | null): string {
  return diagramType === "mindmap" ? "cose-bilkent" : "dagre";
}

function detectMermaidDiagramType(
  mermaid: Mermaid,
  source: string,
): string | null {
  try {
    return mermaid.detectType(source);
  } catch {
    return null;
  }
}

function initializeMermaidWithConfig(
  mermaid: Mermaid,
  source: string,
  config: MermaidConfig,
) {
  mermaid.initialize(config);
  const layout = mermaidLayoutForDiagramType(
    detectMermaidDiagramType(mermaid, source),
  );
  if (layout !== config.layout) {
    mermaid.initialize({ ...config, layout });
  }
}

function initializeMermaidForSource(
  mermaid: Mermaid,
  preferredTheme: Theme,
  source: string,
) {
  const config = buildMermaidConfig(preferredTheme);
  initializeMermaidWithConfig(mermaid, source, config);
}

function buildMermaidConfig(preferredTheme: Theme): MermaidConfig {
  return {
    darkMode: preferredTheme === "dark",
    flowchart: { minNodeWidth: 0, wrappingWidth: 200 },
    fontFamily: "Inter, sans-serif",
    layout: mermaidLayoutForDiagramType(null),
    look: "classic",
    securityLevel: "strict",
    startOnLoad: false,
    suppressErrorRendering: true,
    theme: MERMAID_THEME,
    themeVariables: resolveMermaidThemePalette(),
  };
}

const MERMAID_EXPORT_SECURE = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "htmlLabels",
] as const;

function buildMermaidExportConfig(
  preferredTheme: Theme,
  backgroundColor?: string,
): MermaidConfig {
  const base = buildMermaidConfig(preferredTheme);
  return {
    ...base,
    htmlLabels: false,
    secure: [...MERMAID_EXPORT_SECURE],
    themeVariables: {
      ...base.themeVariables,
      ...(backgroundColor !== undefined ? { background: backgroundColor } : {}),
    },
  };
}

async function renderMermaidForExport(
  mermaid: Mermaid,
  preferredTheme: Theme,
  source: string,
  renderId: string,
  backgroundColor?: string,
): Promise<string> {
  const config = buildMermaidExportConfig(preferredTheme, backgroundColor);
  initializeMermaidWithConfig(mermaid, source, config);
  const result = await mermaid.render(renderId, source);
  return applyMermaidLabelContrast(result.svg);
}

function buildMermaidRenderId(reactId: string): string {
  const safeId = reactId.replace(MERMAID_RENDER_ID_SAFE_CHARACTER_PATTERN, "");
  return `${MERMAID_RENDER_ID_PREFIX}-${safeId}`;
}

function MermaidDiagramContainer({
  children,
  className,
  ref,
  ...containerProps
}: MermaidDiagramContainerProps) {
  return (
    <div
      {...containerProps}
      ref={ref}
      className={cn(
        "my-2 overflow-hidden rounded-md border border-border bg-surface-recessed",
        className,
      )}
    >
      {children}
    </div>
  );
}

function MermaidSvg({
  diagram,
  className,
  style,
}: Pick<ComponentPropsWithoutRef<"div">, "className" | "style"> & {
  diagram: RenderedMermaidDiagram;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const markup = useMemo(() => ({ __html: diagram.svg }), [diagram.svg]);
  useLayoutEffect(() => {
    if (ref.current) improveFlowchartLabelContrast(ref.current);
  }, [markup]);
  useEffect(() => {
    if (ref.current) diagram.bindFunctions?.(ref.current);
  }, [diagram]);

  return (
    <div
      ref={ref}
      className={className}
      role="img"
      aria-label="Mermaid diagram"
      style={style}
      dangerouslySetInnerHTML={markup}
    />
  );
}

function MermaidDiagramDialog({
  copied,
  diagram,
  markCopied,
  onCopyPng,
  onOpenChange,
  open,
  source,
}: MermaidDiagramDialogProps) {
  const [dialogViewportElement, setDialogViewportElement] =
    useState<HTMLDivElement | null>(null);
  const { isDragging, pointerHandlers, resetView, view, zoomAroundCenter } =
    usePanZoom({
      enabled: open,
      limits: MERMAID_DIAGRAM_SCALE_LIMITS,
      viewportElement: dialogViewportElement,
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(84dvh,58rem)] w-full max-w-none gap-0 overflow-hidden border-border bg-background p-0 shadow-sm md:w-[min(96vw,88rem)] [&>button]:right-2 [&>button]:top-2 [&>button]:z-20 [&>button]:flex [&>button]:size-8 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-md [&>button]:bg-surface-scrim/95 [&>button]:text-muted-foreground [&>button]:opacity-100 [&>button]:backdrop-blur-sm [&>button]:hover:bg-state-hover [&>button]:hover:text-foreground">
        <DialogTitle className="sr-only">Mermaid diagram</DialogTitle>
        <DialogDescription className="sr-only">
          Expanded Mermaid diagram preview with zoom and pan controls.
        </DialogDescription>
        <div className="absolute right-2 top-8 z-10 flex h-8 items-center gap-1 rounded-md bg-surface-scrim/95 p-0.5 backdrop-blur-sm md:right-11 md:top-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            onClick={() => zoomAroundCenter(-MERMAID_DIAGRAM_SCALE_STEP)}
            aria-label="Zoom out"
          >
            <Icon name="ZoomOut" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            onClick={() => zoomAroundCenter(MERMAID_DIAGRAM_SCALE_STEP)}
            aria-label="Zoom in"
          >
            <Icon name="ZoomIn" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            onClick={resetView}
            aria-label="Reset view"
          >
            <Icon name="RotateCcw" />
          </Button>
          <MermaidCopyMenu
            backgroundHost={dialogViewportElement}
            canCopyPng
            copied={copied}
            markCopied={markCopied}
            onCopyPng={onCopyPng}
            source={source}
          />
        </div>
        <div
          ref={setDialogViewportElement}
          className={cn(
            "min-h-0 flex-1 touch-none overflow-hidden bg-surface-recessed",
            isDragging ? "cursor-grabbing" : "cursor-grab",
          )}
          {...pointerHandlers}
        >
          <div className="flex h-full w-full items-center justify-center p-6">
            <MermaidSvg
              diagram={diagram}
              className="flex h-full w-full select-none items-center justify-center [&_svg]:block [&_svg]:h-auto [&_svg]:max-h-full [&_svg]:max-w-full"
              style={{
                transform: createPanZoomTransform(view),
                transformOrigin: "center center",
              }}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface PreparedMermaidRender {
  cacheKey: string;
  kind: "cached" | "immediate" | "debounced";
  preferredTheme: MarkdownMermaidDiagramProps["preferredTheme"];
  source: string;
}

export function MarkdownMermaidDiagram({
  preferredTheme,
  source,
}: MarkdownMermaidDiagramProps) {
  const reactId = useId();
  const containerElementRef = useRef<HTMLDivElement>(null);
  const renderId = useMemo(() => buildMermaidRenderId(reactId), [reactId]);
  const renderAttemptRef = useRef(0);
  const appThemeEpoch = useAppThemeEpoch();
  const [initialCachedDiagram] = useState(() =>
    peekMermaidRenderCache(
      buildMermaidRenderCacheKey({ appThemeEpoch, preferredTheme, source }),
    ),
  );
  const [renderState, setRenderState] = useState<MermaidRenderState>(() =>
    initialCachedDiagram === null
      ? { kind: "loading" }
      : { kind: "rendered", diagram: initialCachedDiagram },
  );
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const { copied, markCopied } = useCopiedFeedback();
  const [displayMode, setDisplayMode] =
    useState<MermaidDiagramDisplayMode>("preview");
  const [hasEnteredViewport, setHasEnteredViewport] = useState(
    initialCachedDiagram !== null,
  );
  const [renderedSource, setRenderedSource] = useState<string | null>(
    initialCachedDiagram === null ? null : source,
  );
  const [preparedRender, setPreparedRender] =
    useState<PreparedMermaidRender | null>(null);
  const cacheKey = buildMermaidRenderCacheKey({
    appThemeEpoch,
    preferredTheme,
    source,
  });

  if (
    hasEnteredViewport &&
    (preparedRender === null || preparedRender.cacheKey !== cacheKey)
  ) {
    const cachedDiagram = peekMermaidRenderCache(cacheKey);
    const isSourceUpdate = renderedSource !== null && renderedSource !== source;
    setRenderedSource(source);
    if (cachedDiagram !== null) {
      setRenderState((currentState) =>
        currentState.kind === "rendered" &&
        currentState.diagram === cachedDiagram
          ? currentState
          : { kind: "rendered", diagram: cachedDiagram },
      );
      setDisplayMode("preview");
      setPreparedRender({
        cacheKey,
        kind: "cached",
        preferredTheme,
        source,
      });
    } else {
      if (!isSourceUpdate) {
        setRenderState({ kind: "loading" });
        setDisplayMode("preview");
      }
      setPreparedRender({
        cacheKey,
        kind: isSourceUpdate ? "debounced" : "immediate",
        preferredTheme,
        source,
      });
    }
  }

  useEffect(() => {
    const containerElement = containerElementRef.current;
    if (hasEnteredViewport || containerElement === null) {
      return;
    }
    return observeMermaidViewportEntry(containerElement, () => {
      setHasEnteredViewport(true);
    });
  }, [hasEnteredViewport]);

  useEffect(() => {
    if (preparedRender === null) {
      return;
    }
    if (preparedRender.kind === "cached") {
      readMermaidRenderCache(preparedRender.cacheKey);
      return;
    }

    const lifecycle = { isCurrentRender: true };
    const runRender = () => {
      loadMermaid()
        .then((mermaid) => {
          if (!lifecycle.isCurrentRender) {
            return null;
          }
          initializeMermaidForSource(
            mermaid,
            preparedRender.preferredTheme,
            preparedRender.source,
          );
          return mermaid.render(
            `${renderId}-${++renderAttemptRef.current}`,
            preparedRender.source,
          );
        })
        .then((renderResult) => {
          if (!lifecycle.isCurrentRender || renderResult === null) {
            return;
          }
          const diagram: RenderedMermaidDiagram = {
            bindFunctions: renderResult.bindFunctions,
            svg: renderResult.svg,
          };
          storeMermaidRenderCache(preparedRender.cacheKey, diagram);
          setRenderState({ kind: "rendered", diagram });
        })
        .catch(() => {
          if (!lifecycle.isCurrentRender) {
            return;
          }
          setRenderState((currentState) =>
            currentState.kind === "rendered"
              ? currentState
              : { kind: "source" },
          );
        });
    };

    if (preparedRender.kind === "immediate") {
      runRender();
      return () => {
        lifecycle.isCurrentRender = false;
      };
    }
    const timeoutId = window.setTimeout(
      runRender,
      MERMAID_SOURCE_RENDER_DEBOUNCE_MS,
    );
    return () => {
      lifecycle.isCurrentRender = false;
      window.clearTimeout(timeoutId);
    };
  }, [preparedRender, renderId]);

  const copyPng = (
    backgroundHost: Element | null = containerElementRef.current,
  ): Promise<void> => {
    const backgroundColor = resolveElementBackgroundColor(backgroundHost);
    const dataUrl = (async () => {
      const mermaid = await loadMermaid();
      const svg = await renderMermaidForExport(
        mermaid,
        preferredTheme,
        source,
        `${renderId}-export`,
        backgroundColor,
      );
      return rasterizeSvgToPng(svg, {
        background: backgroundColor,
        scale: 2,
      });
    })();
    return copyPngToClipboardWithToast(dataUrl).then((ok) => {
      if (ok) markCopied();
    });
  };

  const isRendered = renderState.kind === "rendered";
  const showRenderedDiagram = isRendered && displayMode === "preview";
  const showSource =
    renderState.kind === "source" || (isRendered && displayMode === "source");
  const toggleDisplayMode = () => {
    setDisplayMode((currentDisplayMode) =>
      currentDisplayMode === "preview" ? "source" : "preview",
    );
  };

  return (
    <MermaidDiagramContainer ref={containerElementRef}>
      <div className="flex items-center justify-between pl-3 pr-1.5 pt-1.5">
        <span className="font-mono text-xs uppercase text-muted-foreground">
          mermaid
        </span>
        <div className="flex items-center gap-1">
          {isRendered ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              onClick={toggleDisplayMode}
              aria-label="Show Mermaid source"
              aria-pressed={displayMode === "source"}
            >
              <Icon name="Code" />
            </Button>
          ) : null}
          {isRendered ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              onClick={() => setIsDialogOpen(true)}
              aria-label="Open Mermaid diagram"
            >
              <Icon name="Maximize2" />
            </Button>
          ) : null}
          <MermaidCopyMenu
            canCopyPng={isRendered}
            copied={copied}
            markCopied={markCopied}
            onCopyPng={copyPng}
            source={source}
          />
        </div>
      </div>
      {showRenderedDiagram ? (
        <div className="overflow-x-auto px-3 pb-3 pt-2">
          <MermaidSvg
            diagram={renderState.diagram}
            className="min-w-0 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          />
        </div>
      ) : null}
      {renderState.kind === "loading" ? (
        <div className="flex min-h-24 items-center justify-center px-3 pb-3 pt-2 text-xs text-muted-foreground">
          Rendering diagram...
        </div>
      ) : null}
      {showSource ? (
        <pre className="overflow-x-auto px-3 pb-3 pt-1">
          <code className="font-mono text-xs language-mermaid">{source}</code>
        </pre>
      ) : null}
      {isRendered ? (
        <MermaidDiagramDialog
          copied={copied}
          diagram={renderState.diagram}
          markCopied={markCopied}
          onCopyPng={copyPng}
          open={isDialogOpen}
          onOpenChange={setIsDialogOpen}
          source={source}
        />
      ) : null}
    </MermaidDiagramContainer>
  );
}
