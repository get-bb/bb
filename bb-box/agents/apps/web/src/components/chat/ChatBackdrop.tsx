/**
 * agents: what the chat column stands on, in the top of the column and fading out down it
 * (index.css, `.chat-backdrop`). Which one is a setting (Appearance, "Chat backdrop"): fine
 * strands on a current ("threads"), the mesh gradient the app once had behind its panels, three
 * more, or none (the default: BB's canvas is flat). Each is a fragment shader of our own (chatBackdropShaders.ts),
 * and all are smooth: no grain.
 *
 * The page paints a still wash in CSS first. The shader is not on the way to the first paint:
 * it is made once the app is idle, only where WebGL is drawn by a GPU, and fades in over the
 * still one. It moves, and holds still for people who ask for reduced motion and while the page
 * is hidden. With a thread in view (`quiet`) it is a faint glow behind the title bar and no more:
 * what is read is not read over it.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { whenIdle } from "~/lib/lazyWithPreload";

import {
  createChatBackdropPainter,
  type ChatBackdropShader,
  type Rgb,
} from "./chatBackdropShaders";
import { hasFastWebGL } from "./fastWebGL";

// Over a thread it gives out this many times sooner down the column: by about the first quarter.
const QUIET_FALLOFF = 2.8;
// Steps a second.
const SHADER_FPS = 30;

// The three tints, then the three inks lines are drawn in.
const COLOR_VARIABLES = [
  "--chat-backdrop-1",
  "--chat-backdrop-2",
  "--chat-backdrop-3",
  "--chat-backdrop-line-1",
  "--chat-backdrop-line-2",
  "--chat-backdrop-line-3",
];

let probeContext: CanvasRenderingContext2D | null | undefined;

/**
 * The backdrop's colours as the stylesheet has them for this theme (custom properties,
 * color-mix, light-dark), as comma-joined hex: each is set on a probe inside the backdrop, and
 * what it computes to (which may be in oklch) is drawn to a pixel and read back.
 */
function readColors(host: HTMLElement): string | null {
  if (probeContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probeContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  const context = probeContext;
  if (!context) return null;
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.append(probe);
  const colors = COLOR_VARIABLES.map((variable) => {
    probe.style.color = `var(${variable})`;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  });
  probe.remove();
  return colors.join(",");
}

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

export function ChatBackdrop({ quiet }: { readonly quiet: boolean }) {
  const style = useClientSettings((settings) => settings.chatBackdrop);
  if (style === "none") return null;
  // A backdrop of its own for each style: the still wash shows again until the next has drawn.
  return <Backdrop key={style} style={style} quiet={quiet} />;
}

function Backdrop({
  style,
  quiet,
}: {
  readonly style: ChatBackdropShader;
  readonly quiet: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // The colours, comma-joined, once the shader is wanted here.
  const [colors, setColors] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let theme: MutationObserver | undefined;
    const cancelIdle = whenIdle(() => {
      if (!hasFastWebGL()) return;
      setColors(readColors(host));
      // A theme's colours are custom properties in the root's inline style.
      theme = new MutationObserver(() =>
        setColors((current) => readColors(host) ?? current),
      );
      theme.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme-id", "style"],
      });
    });
    return () => {
      cancelIdle();
      theme?.disconnect();
    };
  }, []);

  return (
    <div
      ref={hostRef}
      aria-hidden
      data-chat-backdrop={style}
      data-quiet={quiet ? "true" : "false"}
      className="chat-backdrop"
    >
      <div
        className="chat-backdrop-wash"
        data-covered={shown ? "" : undefined}
      />
      {colors !== null ? (
        <div className="chat-backdrop-live" data-shown={shown ? "" : undefined}>
          <LiveShader
            // A canvas whose context was let go cannot be given another.
            key={`${colors}:${quiet}`}
            shader={style}
            colors={colors}
            still={reducedMotion}
            falloff={quiet ? QUIET_FALLOFF : 1}
            onDrawn={setShown}
          />
        </div>
      ) : null}
    </div>
  );
}

/** The shader, which fades itself out down the column. */
function LiveShader({
  shader,
  colors,
  still,
  falloff,
  onDrawn,
}: {
  readonly shader: ChatBackdropShader;
  readonly colors: string;
  readonly still: boolean;
  readonly falloff: number;
  /** A state setter, so it is the same function every render. */
  readonly onDrawn: (drawn: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    const painter = createChatBackdropPainter(canvas, shader);
    if (!painter) return;
    const all = colors.split(",").map(hexToRgb);
    const wash = all.slice(0, 3);
    const line = all.slice(3, 6);
    const started = performance.now();
    const draw = () =>
      painter.draw({
        width: host.clientWidth,
        height: host.clientHeight,
        time: still ? 0 : (performance.now() - started) / 1000,
        falloff,
        wash,
        line,
      });
    draw();
    onDrawn(true);
    const resize = new ResizeObserver(draw);
    resize.observe(host);
    const interval = still
      ? 0
      : window.setInterval(() => {
          if (!document.hidden) draw();
        }, 1000 / SHADER_FPS);
    return () => {
      resize.disconnect();
      window.clearInterval(interval);
      painter.dispose();
    };
  }, [shader, colors, still, falloff, onDrawn]);
  return <canvas ref={canvasRef} className="size-full" />;
}
