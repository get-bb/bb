import { portraitSize } from "./orbit";
export const frameDocument = String.raw`<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; connect-src blob:; worker-src blob:; base-uri 'none'; form-action 'none'">
<canvas id="dot" width="192" height="192"></canvas>
<script type="module">
let canvas = document.getElementById("dot");
const size = canvas.width;
const side = ${portraitSize};
const copy = document.createElement("canvas");
copy.width = copy.height = size;
const context = copy.getContext("2d", { willReadFrequently: true });
let port,
  lib,
  engine,
  character,
  job,
  frame,
  last = 0,
  started,
  submitted = false,
  crop;
const url = (file, type = "text/javascript") =>
  URL.createObjectURL(new Blob([file], { type }));
function fail(stage) {
  clearTimeout(reset);
  cancelAnimationFrame(frame);
  port.postMessage({ kind: "failed", stage, id: job?.id });
  job = null;
}
function bounds() {
  const pixels = context.getImageData(0, 0, size, size).data;
  let l = size,
    t = size,
    r = -1,
    b = -1;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (pixels[4 * (y * size + x) + 3] < 12) continue;
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
  if (r <= l || b <= t) return;
  const width = Math.max(r - l + 1, b - t + 1) * (job.live ? 1.12 : 1.035);
  return [(r + l + 1 - width) / 2, (t + b + 1 - width) / 2, width];
}
function render(now) {
  if (!job) return;
  frame = requestAnimationFrame(render);
  if (now - last < 40) return;
  last = now;
  try {
    if (gaze && character.setReadyGaze(gaze.x, gaze.y, now / 1000)) gaze = null;
    const ok = character.render(now / 1000);
    const prep = character.preparationStats();
    if (
      character.renderError() ||
      prep.failed ||
      (!crop && now - started > 18000)
    )
      return fail("render");
    if (!ok || prep.pending || character.hasPendingUpdate()) return;
    if (!submitted) {
      submitted = true;
      character.setReducedMotion(!job.live);
      return;
    }
    if (!crop) {
      context.clearRect(0, 0, size, size);
      context.drawImage(canvas, 0, 0);
      crop = bounds();
      if (!crop) return;
      if (job.live) idle();
    }
    const [x, y, width] = crop;
    context.clearRect(0, 0, side, side);
    context.drawImage(canvas, x, y, width, width, 0, 0, side, side);
    const pixels = context.getImageData(0, 0, side, side).data;
    port.postMessage({ kind: "frame", id: job.id, pixels }, [pixels.buffer]);
    if (!job.live) {
      cancelAnimationFrame(frame);
      character.setActive(false);
    }
  } catch {
    fail("paint");
  }
}
let animated = false,
  sequence = 0n,
  episode = 0n,
  kind = 0,
  reset,
  gaze;
function move(activity) {
  const command = activity
    ? lib.ActivityCommandType.Start
    : lib.ActivityCommandType.Stop;
  if (!kind && !activity) return;
  const result = character.applyActivity({
    command,
    sequence: ++sequence,
    episodeId: activity ? ++episode : episode,
    episodeHighWater: 0n,
    activity: activity || kind,
    outcome: 0,
    entry: 0,
  });
  if (result !== 0) throw Error("motion " + result);
  kind = activity;
}
function idle() {
  const result = character.cycle({
    activities: [
      lib.ActivityKind.LookAround,
      lib.ActivityKind.Breathe,
      lib.ActivityKind.CuriousTilt,
    ],
    order: lib.CycleOrder.Shuffled,
    restBetweenPasses: [4000, 8000],
    restMotion: lib.CycleRestMotion.GentleFloat,
    seed: Math.floor(Math.random() * 4294967296),
    sequence: ++sequence,
    episodeId: ++episode,
  });
  if (result !== 0) return move(lib.ActivityKind.Ready);
  kind = lib.ActivityKind.LookAround;
}
function gesture(data) {
  clearTimeout(reset);
  gaze = null;
  if (data.kind === "react") {
    character.clearReadyGaze(performance.now() / 1000);
    move(lib.ActivityKind.Wave);
  } else {
    if (kind !== lib.ActivityKind.Ready) move(lib.ActivityKind.Ready);
    gaze = data;
  }
  reset = setTimeout(() => {
    try {
      gaze = null;
      character.clearReadyGaze(performance.now() / 1000);
      idle();
    } catch {
      fail("idle");
    }
  }, 2200);
}
function handle({ data }) {
  try {
    if (data.kind === "stop") {
      clearTimeout(reset);
      cancelAnimationFrame(frame);
      character?.setActive(false);
      job = null;
      return;
    }
    if (data.kind === "show") {
      cancelAnimationFrame(frame);
      job = data;
      if (engine.validateAppearance(job.state)) return fail("appearance");
      clearTimeout(reset);
      gaze = null;
      if (character && animated !== job.live) {
        character.delete();
        const fresh = canvas.cloneNode();
        canvas.replaceWith(fresh);
        canvas = fresh;
        character = null;
        kind = 0;
        sequence = episode = 0n;
      }
      if (!character) {
        animated = job.live;
        character = new engine.Character("#dot", size, size, {
          activities: animated,
          readyFirst: animated,
        });
        if (animated)
          character.applyActivity({
            command: lib.ActivityCommandType.Restore,
            sequence: 0n,
            episodeId: 0n,
            episodeHighWater: 0n,
            activity: 0,
            outcome: 0,
            entry: 1,
          });
        character.setQuality(lib.Quality.Compact);
        character.setDisplayScale(1);
      }
      character.setActive(true);
      character.setReducedMotion(!job.live);
      if (character.restore(engine.normalizeAppearance(job.state)))
        return fail("restore");
      move(0);
      crop = null;
      submitted = false;
      started = performance.now();
      frame = requestAnimationFrame(render);
    } else if (job?.live && job.id === data.id && crop) {
      gesture(data);
    }
  } catch {
    fail("character");
  }
}
async function init(event) {
  if (event.source !== parent || !event.ports.length || port) return;
  port = event.ports[0];
  const { module, wasm, data } = event.data;
  try {
    const moduleURL = url(module);
    const files = {
      "orbit-characters.wasm": url(wasm, "application/wasm"),
      "orbit-characters.data": url(data, "application/octet-stream"),
    };
    lib = await import(moduleURL);
    engine = await lib.default({
      locateFile: (file) => files[file],
      onAbort: () => fail("abort"),
      printErr: () => {},
    });
    function prepare() {
      let instance;
      self.onmessage = async ({ data: request }) => {
        const { id, args } = request;
        if (!args) {
          const { module, wasm, data } = request;
          const url = (bytes, type) =>
            URL.createObjectURL(new Blob([bytes], { type }));
          const files = {
            "orbit-characters.wasm": url(wasm, "application/wasm"),
            "orbit-characters.data": url(data, "application/octet-stream"),
          };
          instance = import(url(module, "text/javascript")).then((lib) =>
            lib.default({ locateFile: (file) => files[file] }),
          );
          return;
        }
        try {
          const runtime = await instance;
          const { bytes, error, milliseconds } = runtime.orbitPrepareAssembly(
            ...args,
          );
          postMessage(
            { id, bytes, error, milliseconds },
            bytes ? [bytes.buffer] : [],
          );
        } catch {
          postMessage({ id, error: "Assembly failed" });
        }
      };
    }
    const worker = new Worker(url("(" + prepare.toString() + ")()"));
    worker.postMessage({ module, wasm, data }, [module, wasm, data]);
    worker.onerror = () => fail("abort");
    worker.onmessage = ({ data: { id, bytes, error, milliseconds } }) => {
      engine.orbitCompletePreparation(
        id,
        bytes ?? null,
        error || "",
        milliseconds ?? 0,
      );
    };
    engine.orbitPrepare = (id, ...args) => worker.postMessage({ id, args });
    port.onmessage = handle;
    port.postMessage({ kind: "ready" });
  } catch {
    fail("engine");
  }
}
addEventListener("message", init);
</script>`;
