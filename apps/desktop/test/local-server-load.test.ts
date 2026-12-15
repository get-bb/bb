import { describe, expect, it, vi } from "vitest";
import {
  createSharedStart,
  isLocalServerSelected,
  loadLocalServerPage,
  showLocalServerView,
} from "../src/local-server-load.js";
import type { ServerTargetStore } from "../src/server-target.js";

type DesktopServerTarget = ReturnType<ServerTargetStore["getTarget"]>;

const REMOTE: DesktopServerTarget = {
  kind: "custom",
  url: "http://bb-host.tailnet.ts.net:38886",
};
const LOCAL: DesktopServerTarget = { kind: "builtin" };

function createSelection() {
  let target = LOCAL;
  return {
    isSelected: () => isLocalServerSelected({ getTarget: () => target }),
    pick: (next: DesktopServerTarget) => {
      target = next;
    },
  };
}

describe("loadLocalServerPage", () => {
  it("opens the local server while this computer is selected", async () => {
    const loadUrl = vi.fn(async () => {});

    await expect(
      loadLocalServerPage({
        isSelected: createSelection().isSelected,
        loadUrl,
        signIn: async () => {},
      }),
    ).resolves.toBe(true);

    expect(loadUrl).toHaveBeenCalledOnce();
  });

  it("keeps the remote server that the user picked while the local server started", async () => {
    const selection = createSelection();
    const loadUrl = vi.fn(async () => {});

    await expect(
      loadLocalServerPage({
        isSelected: selection.isSelected,
        loadUrl,
        signIn: async () => selection.pick(REMOTE),
      }),
    ).resolves.toBe(false);

    expect(loadUrl).not.toHaveBeenCalled();
  });

  it("opens the local server when the user switched away and back during the start", async () => {
    const selection = createSelection();
    const loadUrl = vi.fn(async () => {});
    selection.pick(REMOTE);

    await expect(
      loadLocalServerPage({
        isSelected: selection.isSelected,
        loadUrl,
        signIn: async () => selection.pick(LOCAL),
      }),
    ).resolves.toBe(true);

    expect(loadUrl).toHaveBeenCalledOnce();
  });

  it("ignores a failed page load when the user switched during the load", async () => {
    const selection = createSelection();

    await expect(
      loadLocalServerPage({
        isSelected: selection.isSelected,
        loadUrl: async () => {
          selection.pick(REMOTE);
          throw new Error("ERR_CONNECTION_REFUSED (-102)");
        },
        signIn: async () => {},
      }),
    ).resolves.toBe(false);
  });

  it("reports a failed page load while this computer is selected", async () => {
    await expect(
      loadLocalServerPage({
        isSelected: createSelection().isSelected,
        loadUrl: async () => {
          throw new Error("ERR_CONNECTION_REFUSED (-102)");
        },
        signIn: async () => {},
      }),
    ).rejects.toThrow("ERR_CONNECTION_REFUSED");
  });
});

describe("createSharedStart", () => {
  it("gives a switch back to this computer the start that is already running", async () => {
    let finish: (runtime: string | null) => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    const start = createSharedStart(run);

    const first = start.start(undefined);
    const second = start.pending();
    const third = start.start(undefined);
    finish("ready");

    expect(await Promise.all([first, second, third])).toEqual([
      "ready",
      "ready",
      "ready",
    ]);
    expect(run).toHaveBeenCalledOnce();
    expect(start.pending()).toBeNull();
  });

  it("starts again after a failed start", async () => {
    const run = vi
      .fn<(args: undefined) => Promise<string>>()
      .mockRejectedValueOnce(new Error("spawn failed"))
      .mockResolvedValueOnce("ready");
    const start = createSharedStart(run);

    await expect(start.start(undefined)).rejects.toThrow("spawn failed");
    await expect(start.start(undefined)).resolves.toBe("ready");
  });
});

describe("showLocalServerView", () => {
  it("shows the stopped local server while this computer is selected", async () => {
    const logSkipped = vi.fn();
    const show = vi.fn(async () => {});

    await showLocalServerView({
      isSelected: createSelection().isSelected,
      logSkipped,
      show,
    });

    expect(show).toHaveBeenCalledOnce();
    expect(logSkipped).not.toHaveBeenCalled();
  });

  it("only logs the stopped local server while a remote server is selected", async () => {
    const selection = createSelection();
    const logSkipped = vi.fn();
    const show = vi.fn(async () => {});
    selection.pick(REMOTE);

    await showLocalServerView({
      isSelected: selection.isSelected,
      logSkipped,
      show,
    });

    expect(show).not.toHaveBeenCalled();
    expect(logSkipped).toHaveBeenCalledOnce();
  });
});
