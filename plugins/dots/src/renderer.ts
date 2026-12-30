import { portraitSize, resourcePath } from "./orbit";
import { completeFrame, loadStill, recentStill, saveStill } from "./thumbnails";
import { frameDocument } from "./orbit-frame";

type View = {
  portrait: string;
  live: boolean;
  canvas: HTMLCanvasElement;
  drawn: (live: boolean) => void;
  unavailable: () => void;
  playing?: boolean;
};
type Job = { id: number; portrait: string; live: boolean };
async function asset(name: string, signal: AbortSignal) {
  const result = await fetch(
    "/api/v1/plugins/bb--dots/http" + resourcePath + name,
    { signal, redirect: "error" },
  );
  if (!result.ok) throw new Error("Unavailable portrait renderer");
  return result.arrayBuffer();
}
function stage() {
  const views = new Set<View>();
  const failed = new Set<string>();
  const thumbs = new Map<string, ImageData>();
  const loading = new Map<string, number>();
  function hydrate(portrait: string) {
    function finish(image?: ImageData) {
      if (loading.get(portrait) !== timer) return;
      window.clearTimeout(timer);
      loading.delete(portrait);
      if (image) {
        thumbs.set(portrait, image);
        for (const view of views)
          if (view.portrait === portrait) paint(view, image);
      }
      schedule();
    }
    const timer = window.setTimeout(() => finish(), 150);
    loading.set(portrait, timer);
    void loadStill(portrait).then(finish);
  }
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let job: Job | undefined;
  let seq = 0;
  let channel: MessageChannel | undefined;
  let ready = false;
  let frame: HTMLIFrameElement | undefined;
  let timer: number | undefined;
  let controller: AbortController | undefined;

  function dispose() {
    window.clearTimeout(timer);
    controller?.abort();
    channel?.port1.close();
    frame?.remove();
    channel = frame = controller = job = undefined;
    ready = false;
  }
  function unavailable(portrait?: string) {
    if (portrait) failed.add(portrait);
    for (const view of views) {
      if (
        (!portrait || portrait === view.portrait) &&
        view.playing === undefined &&
        !loading.has(view.portrait)
      )
        view.unavailable();
    }
    if (!portrait) dispose();
  }
  function paint(v: View, image: ImageData, live = false) {
    const ctx = v.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return v.unavailable();
    ctx.putImageData(image, 0, 0);
    if (v.playing !== live) {
      v.playing = live;
      v.drawn(live);
    }
  }
  function receive({ data }: MessageEvent) {
    if (data.kind === "ready") {
      ready = true;
      schedule();
      return;
    }
    if (data.kind === "failed") {
      if (
        data.id !== undefined &&
        data.id !== job?.id &&
        data.stage !== "abort"
      )
        return;
      if (!job || data.stage === "abort") {
        unavailable();
        return;
      }
      unavailable(job.portrait);
      job = undefined;
      schedule();
      return;
    }
    if (data.kind !== "frame" || !job || job.id !== data.id) return;
    if (!completeFrame(data.pixels)) {
      if (!job.live) {
        unavailable(job.portrait);
        job = undefined;
        schedule();
      }
      return;
    }
    const image = new ImageData(data.pixels, portraitSize, portraitSize);
    if (!job.live) {
      thumbs.set(job.portrait, image);
      void saveStill(job.portrait, image);
    }
    for (const view of views) {
      if (view.portrait === job.portrait && (!job.live || view.live))
        paint(view, image, job.live);
    }
    if (!job.live) {
      job = undefined;
      schedule();
    }
  }
  async function start() {
    const local = new AbortController();
    controller = local;
    timer = window.setTimeout(() => unavailable(), 45000);
    const [module, wasm, data] = await Promise.all(
      ["module", "wasm", "data"].map((name) => asset(name, local.signal)),
    );
    if (local.signal.aborted) return;
    const iframe = document.createElement("iframe");
    frame = iframe;
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.title = "Dot renderer";
    iframe.style.cssText =
      "position:fixed;top:0;left:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
    iframe.onload = () => {
      if (local.signal.aborted) return;
      iframe.onload = null;
      channel = new MessageChannel();
      channel.port1.onmessage = receive;
      iframe.contentWindow?.postMessage({ module, wasm, data }, "*", [
        channel.port2,
        module,
        wasm,
        data,
      ]);
    };
    iframe.srcdoc = frameDocument;
    document.body.append(iframe);
  }
  function schedule() {
    const available = [...views].filter(
      (v) => !failed.has(v.portrait) && !loading.has(v.portrait),
    );
    const still = available.find((v) => !thumbs.has(v.portrait));
    const next = document.hidden
      ? undefined
      : (still ?? (!motion.matches && available.find((v) => v.live)));
    for (const view of views) {
      if (view.playing && (!next || next.portrait !== view.portrait || still)) {
        const thumb = thumbs.get(view.portrait);
        if (thumb) paint(view, thumb);
      }
    }
    if (!next) {
      if (job) channel?.port1.postMessage({ kind: "stop" });
      job = undefined;
      window.clearTimeout(timer);
      timer = window.setTimeout(dispose, 5000);
      return;
    }
    if (!controller) {
      const startup = start();
      const attempt = controller;
      void startup.catch(() => {
        if (controller === attempt && !ready) unavailable();
      });
      return;
    }
    if (!ready || !channel) return;
    window.clearTimeout(timer);
    const live = !still;
    if (job?.portrait === next.portrait && job.live === live) return;
    job = { id: ++seq, portrait: next.portrait, live };
    const state = Uint8Array.from(atob(next.portrait), (ch) =>
      ch.charCodeAt(0),
    );
    channel.port1.postMessage({ kind: "show", id: seq, state, live }, [
      state.buffer,
    ]);
  }
  motion.addEventListener("change", schedule);
  document.addEventListener("visibilitychange", schedule);
  return {
    attach(view: View) {
      views.add(view);
      const thumb = thumbs.get(view.portrait) ?? recentStill(view.portrait);
      if (thumb) {
        thumbs.set(view.portrait, thumb);
        paint(view, thumb);
      } else if (failed.has(view.portrait)) view.unavailable();
      else if (!loading.has(view.portrait)) hydrate(view.portrait);
      schedule();
      return () => {
        views.delete(view);
        if (![...views].some((v) => v.portrait === view.portrait)) {
          window.clearTimeout(loading.get(view.portrait));
          loading.delete(view.portrait);
          thumbs.delete(view.portrait);
        }
        if (views.size) {
          schedule();
          return;
        }
        motion.removeEventListener("change", schedule);
        document.removeEventListener("visibilitychange", schedule);
        dispose();
        current = undefined;
      };
    },
    gesture(portrait: string, point?: { x: number; y: number }) {
      if (job?.live && job.portrait === portrait)
        channel?.port1.postMessage({
          id: job.id,
          kind: point ? "gaze" : "react",
          ...point,
        });
    },
  };
}
let current: ReturnType<typeof stage> | undefined;
export function attach(view: View) {
  current ??= stage();
  return current.attach(view);
}
export function gesture(portrait: string, point?: { x: number; y: number }) {
  current?.gesture(portrait, point);
}
