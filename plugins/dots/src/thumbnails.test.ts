import { afterEach, expect, it, vi } from "vitest";
import { portraitSize, version } from "./orbit";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.useRealTimers();
});
function setup() {
  const files = new Map<string, Uint8ClampedArray>();
  const put = vi.fn(async (id: string, value: Response) =>
    files.set(id, new Uint8ClampedArray(await value.arrayBuffer())),
  );
  const match = vi.fn(async (id: string) => {
    const pixels = files.get(id);
    return pixels ? new Response(pixels.slice()) : undefined;
  });
  const cache = {
    put,
    match,
    keys: async () => Array.from(files.keys()),
    delete: async (id: string) => files.delete(id),
  };
  const open = vi.fn(async () => cache);
  const fetch = vi.fn(async () => {
    throw new Error("engine offline");
  });
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("window", {
    caches: { open, delete: async () => files.clear() },
    location: { origin: "https://example.test" },
    matchMedia: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
  const image = new ImageData(
    new Uint8ClampedArray(portraitSize * portraitSize * 4).fill(255),
    portraitSize,
    portraitSize,
  );
  function view(portrait: string, live = false) {
    const paint = vi.fn();
    const drawn = vi.fn();
    const canvas = documentCanvas(paint);
    return { canvas, portrait, live, drawn, paint, unavailable: vi.fn() };
  }
  return { files, open, match, image, view, fetch };
}
function documentCanvas(putImageData: () => void) {
  return {
    getContext: () => ({ putImageData }),
  } as unknown as HTMLCanvasElement;
}
it("shares a persistent still across simultaneous views and waits to start Orbit until animation is needed", async () => {
  const f = setup();
  const id = "synthetic-portrait";
  const { saveStill } = await import("./thumbnails");
  await saveStill(id, f.image);
  const [key] = f.files.keys();
  expect(key).toContain("/" + version + "/" + portraitSize + "/");
  expect(key).not.toContain(id);
  vi.resetModules();
  const { attach } = await import("./renderer");
  const a = f.view(id),
    b = f.view(id);
  const offA = attach(a),
    offB = attach(b);
  try {
    await vi.waitFor(() => expect(a.drawn).toHaveBeenCalledWith(false));
    expect(b.drawn).toHaveBeenCalledWith(false);
    expect(f.match).toHaveBeenCalledOnce();
    expect(f.fetch).not.toHaveBeenCalled();
  } finally {
    offA();
    offB();
  }
  const header = f.view(id, true);
  const abort = attach(header);
  try {
    expect(header.drawn).toHaveBeenCalledWith(false);
    expect(header.paint).toHaveBeenCalledOnce();
    expect(f.fetch).toHaveBeenCalled();
    expect(header.drawn.mock.invocationCallOrder[0]).toBeLessThan(
      f.fetch.mock.invocationCallOrder[0],
    );
    expect(f.match).toHaveBeenCalledOnce();
  } finally {
    abort();
  }
});
it("stops waiting when the renderer is offline and preserves cached views", async () => {
  const f = setup();
  const { saveStill } = await import("./thumbnails");
  await saveStill("cached", f.image);
  const { attach } = await import("./renderer");
  const cached = f.view("cached"),
    missing = f.view("uncached");
  const a = attach(cached),
    b = attach(missing);
  try {
    await vi.waitFor(() => expect(missing.unavailable).toHaveBeenCalledOnce());
    expect(cached.drawn).toHaveBeenCalledWith(false);
    expect(cached.unavailable).not.toHaveBeenCalled();
  } finally {
    a();
    b();
  }
});
it("invalidates on a new appearance, rejects incomplete and blank frames, and clears both stores", async () => {
  const f = setup();
  const { loadStill, saveStill, clearStills, recentStill } =
    await import("./thumbnails");
  await saveStill("first", f.image);
  expect(await loadStill("second")).toBeUndefined();
  const [key] = f.files.keys();
  f.files.set(key, new Uint8ClampedArray(40));
  expect(await loadStill("first")).toBeUndefined();
  f.files.set(key, new Uint8ClampedArray(f.image.data.length));
  expect(await loadStill("first")).toBeUndefined();
  expect(recentStill("first")).toBe(f.image);
  await clearStills();
  expect(recentStill("first")).toBeUndefined();
  expect(f.files.size).toBe(0);
});
it("limits retained frames and handles restricted browser storage", async () => {
  const f = setup();
  const { loadStill, saveStill, recentStill } = await import("./thumbnails");
  for (let i = 0; i < 26; i++) await saveStill(String(i), f.image);
  expect(f.files.size).toBe(24);
  expect(recentStill("0")).toBeUndefined();
  expect(await loadStill("0")).toBeUndefined();
  f.open.mockRejectedValue(new Error("disabled"));
  await saveStill("blocked", f.image);
  expect(recentStill("blocked")).toBe(f.image);
  expect(await loadStill("blocked")).toBeUndefined();
});
it("does not paint a detached view when a pending disk read finishes", async () => {
  const f = setup();
  const { attach } = await import("./renderer");
  const load = Promise.withResolvers<Response>();
  f.match.mockReturnValueOnce(load.promise);
  const v = f.view("old");
  const off = attach(v);
  await vi.waitFor(() => expect(f.match).toHaveBeenCalledOnce());
  off();
  load.resolve(new Response(f.image.data));
  const { recentStill } = await import("./thumbnails");
  await vi.waitFor(() => expect(recentStill("old")).toBeDefined());
  expect(v.drawn).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});
