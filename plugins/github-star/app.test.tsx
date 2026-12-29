// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { fakeService } from "@get-bb/plugin/testing";
import { IDLE_MS } from "./app";
import { GitHubStar, type ClaimOutcome } from "./contract";

const app = await loadPluginApp(() => import("./app"));

function mountPrompt(outcomes: ClaimOutcome[]) {
  render(<Toaster />);
  return renderSlot(
    app.appOverlays[0]!,
    {},
    {
      services: [
        fakeService(GitHubStar, {
          claim: async () => ({ outcome: outcomes.shift() ?? "done" }),
        }),
      ],
    },
  );
}

async function idle(ms = IDLE_MS): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

describe("GitHub Star prompt", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    toast.dismiss();
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stops for good once the server says it already asked", async () => {
    const slot = mountPrompt(["done"]);
    await idle();
    fireEvent.pointerDown(window);
    await idle(IDLE_MS * 3);

    expect(slot.rpcCalls).toHaveLength(1);
    expect(screen.queryByText("Enjoying bb?")).toBeNull();
  });
});
