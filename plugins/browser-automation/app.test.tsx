// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import {
  BrowserAutomation,
  type PreviewFrame,
  type Session,
} from "./contracts.js";
import { closeLightbox } from "./lightbox-store.js";

const app = await loadPluginApp(() => import("./app"));
const directive = app.messageDirectives[0]!;
const overlay = app.appOverlays[0]!;

afterEach(() => {
  cleanup();
  closeLightbox();
});

const session: Session = {
  id: "1a12a3f1-12de-4fbb-a011-df0905678757",
  threadId: "thr_1",
  hostId: "host",
  backend: "local",
  state: "ready",
  createdAt: 1,
  expiresAt: 4_000_000_000_000,
};
const frame = (
  sequence: number,
  title = "Cart",
  url = "https://shop.test/cart?step=2",
): PreviewFrame => ({
  sequence,
  mimeType: "image/jpeg",
  data: `bytes${sequence}`,
  width: 1280,
  height: 640,
  url,
  title,
});
const hang = () => new Promise<never>(() => {});
const props = (sessionId: string = session.id) => ({
  attributes: { session: sessionId },
  source: `::browser-preview{session="${sessionId}"}`,
  message: { id: "msg_1", threadId: "thr_1", turnId: "turn_1", projectId: "p" },
  openWorkspaceFile: null,
});
const previewInputs = (slot: {
  rpcCalls: { method: string; input: unknown }[];
}) =>
  slot.rpcCalls
    .filter((call) => call.method === "svc.browser-automation.preview")
    .map((call) => call.input);

describe("inline browser preview", () => {
  it("streams frames by resuming from the last sequence", async () => {
    let polls = 0;
    let deliverFirst!: () => void;
    const firstReady = new Promise<void>((resolve) => {
      deliverFirst = resolve;
    });
    let deliverSecond!: () => void;
    const secondReady = new Promise<void>((resolve) => {
      deliverSecond = resolve;
    });
    const slot = renderSlot(directive, props(), {
      services: [
        fakeService(BrowserAutomation, {
          preview: async () => {
            polls += 1;
            if (polls === 1) {
              await firstReady;
              return { session, frame: frame(4) };
            }
            if (polls === 2) {
              await secondReady;
              return { session, frame: frame(5, "Checkout") };
            }
            return hang();
          },
        }),
      ],
    });
    expect(await slot.findByRole("status")).toBeTruthy();
    expect(slot.getByText("Connecting")).toBeTruthy();
    deliverFirst();
    const first = await slot.findByAltText("Live view of Cart");
    expect(first.getAttribute("src")).toBe("data:image/jpeg;base64,bytes4");
    expect(slot.getByText("shop.test/cart")).toBeTruthy();
    expect(slot.getByText("Live")).toBeTruthy();
    deliverSecond();
    const second = await slot.findByAltText(
      "Live view of Checkout",
      {},
      { timeout: 3_000 },
    );
    expect(second.getAttribute("src")).toBe("data:image/jpeg;base64,bytes5");
    await waitFor(() =>
      expect(previewInputs(slot)).toEqual(
        [0, 4, 5].map((afterSequence) => ({
          threadId: "thr_1",
          sessionId: session.id,
          afterSequence,
          size: "thumbnail",
        })),
      ),
    );
  });

  it("gives up on a session it can never read, such as one copied into a fork", async () => {
    vi.useFakeTimers();
    try {
      const slot = renderSlot(directive, props(), {
        services: [
          fakeService(BrowserAutomation, {
            preview: () => {
              throw new Error("Session does not belong to this thread");
            },
          }),
        ],
      });
      for (let attempt = 0; attempt < 8; attempt++)
        await act(() => vi.advanceTimersByTimeAsync(16_000));
      expect(slot.getByText("Unavailable")).toBeTruthy();
      expect(previewInputs(slot)).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("expanded browser preview", () => {
  it("stays open and live when the inline card is paginated out of the timeline", async () => {
    let overlayPolls = 0;
    const card = renderSlot(directive, props(), {
      services: [
        fakeService(BrowserAutomation, {
          preview: () => ({ session, frame: frame(1) }),
        }),
      ],
    });
    const lightbox = renderSlot(
      overlay,
      {},
      {
        services: [
          fakeService(BrowserAutomation, {
            preview: () => {
              overlayPolls += 1;
              return { session, frame: frame(100 + overlayPolls) };
            },
          }),
        ],
      },
    );
    await card.findByAltText("Live view of Cart");
    fireEvent.click(
      card.getByRole("button", { name: "Expand browser preview" }),
    );
    await lightbox.findByRole("dialog");
    card.unmount();
    const before = overlayPolls;
    await waitFor(() => expect(overlayPolls).toBeGreaterThan(before + 1), {
      timeout: 3_000,
    });
    expect(lightbox.getByRole("dialog").querySelector("img")).toBeTruthy();
  });
});
