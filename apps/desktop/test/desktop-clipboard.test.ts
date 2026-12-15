import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerDesktopClipboardIpc } from "../src/desktop-clipboard.js";
import {
  BB_DESKTOP_COPY_PNG_CHANNEL,
  BB_DESKTOP_WRITE_CLIPBOARD_CHANNEL,
} from "../src/desktop-window-command-ipc.js";

const mock = vi.hoisted(() => {
  type Handler = (
    event: { sender: { id: number } },
    payload: unknown,
  ) => Promise<void>;
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    write: vi.fn(async (_items: unknown[]) => {}),
    writeText: vi.fn(async (_text: string) => {}),
    handle: vi.fn((channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    }),
    createFromDataURL: vi.fn((dataUrl: string) => ({
      isEmpty: () => dataUrl === "data:image/png;base64,EMPTY",
      toPNG: () => Buffer.from("png-bytes"),
    })),
  };
});

vi.mock("electron", () => ({
  clipboard: { write: mock.write, writeText: mock.writeText },
  ClipboardItem: class {
    constructor(readonly items: Record<string, unknown>) {}
  },
  ipcMain: { handle: mock.handle },
  nativeImage: { createFromDataURL: mock.createFromDataURL },
}));

beforeEach(() => {
  vi.clearAllMocks();
  registerDesktopClipboardIpc(new Set([42]));
});

function request(id: number, payload: unknown): Promise<void> {
  const handler = mock.handlers.get(BB_DESKTOP_WRITE_CLIPBOARD_CHANNEL);
  if (handler === undefined) throw new Error("clipboard handler missing");
  return handler({ sender: { id } }, payload);
}

describe("desktop clipboard writes", () => {
  it("rejects writes from other web contents", async () => {
    await expect(request(99, { text: "plain" })).rejects.toThrow(
      "Clipboard writes are limited to bb windows",
    );
    expect(mock.writeText).not.toHaveBeenCalled();
  });

  it("rejects malformed content", async () => {
    await expect(request(42, { text: 1 })).rejects.toThrow();
    await expect(request(42, { text: "plain", image: "x" })).rejects.toThrow();
    expect(mock.writeText).not.toHaveBeenCalled();
    expect(mock.write).not.toHaveBeenCalled();
  });
});

describe("desktop PNG clipboard writes", () => {
  let handler: (
    event: { sender: { id: number } },
    payload: unknown,
  ) => Promise<void>;

  beforeEach(() => {
    const h = mock.handlers.get(BB_DESKTOP_COPY_PNG_CHANNEL);
    if (h === undefined) throw new Error("copyPng handler missing");
    handler = h;
  });

  it("gates writes to application windows before decoding", async () => {
    await expect(
      handler(
        { sender: { id: 99 } },
        { dataUrl: "data:image/png;base64,AAAA" },
      ),
    ).rejects.toThrow("Clipboard writes are limited to bb windows");
    expect(mock.createFromDataURL).not.toHaveBeenCalled();
    expect(mock.write).not.toHaveBeenCalled();
  });

  it.each([
    ["legacy string", "data:image/png;base64,AAAA"],
    ["malformed shape", 42],
    ["missing data URL", {}],
    ["extra key", { dataUrl: "data:image/png;base64,AAAA", text: "no" }],
    ["wrong MIME", { dataUrl: "data:image/jpeg;base64,AAAA" }],
    ["malformed data URL", { dataUrl: "data:image/png;base64,not base64!" }],
  ])(
    "rejects a %s payload before native image decoding",
    async (_label, payload) => {
      await expect(handler({ sender: { id: 42 } }, payload)).rejects.toThrow();
      expect(mock.createFromDataURL).not.toHaveBeenCalled();
      expect(mock.write).not.toHaveBeenCalled();
    },
  );

  it("rejects an oversized data URL before native image decoding", async () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(64 * 1024 * 1024)}`;
    await expect(
      handler({ sender: { id: 42 } }, { dataUrl }),
    ).rejects.toThrow();
    expect(mock.createFromDataURL).not.toHaveBeenCalled();
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("rejects an undecodable image", async () => {
    await expect(
      handler(
        { sender: { id: 42 } },
        { dataUrl: "data:image/png;base64,EMPTY" },
      ),
    ).rejects.toThrow("did not decode");
    expect(mock.write).not.toHaveBeenCalled();
  });

  it("writes a decodable PNG as an image/png ClipboardItem", async () => {
    await handler(
      { sender: { id: 42 } },
      { dataUrl: "data:image/png;base64,AAAA" },
    );
    expect(mock.createFromDataURL).toHaveBeenCalledWith(
      "data:image/png;base64,AAAA",
    );
    expect(mock.write).toHaveBeenCalledOnce();
    const items = mock.write.mock.calls[0]?.[0] as Array<{
      items: Record<string, unknown>;
    }>;
    expect(items[0]?.items["image/png"]).toBeInstanceOf(Blob);
  });
});
