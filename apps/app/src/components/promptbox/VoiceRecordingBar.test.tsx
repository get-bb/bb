// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceLevels } from "@/lib/voice-levels";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

const waveform = vi.hoisted(() => ({
  levels: undefined as VoiceLevels | null | undefined,
}));

vi.mock("./WaveformVisualizer.js", () => ({
  WaveformVisualizer: ({ levels }: { levels: VoiceLevels | null }) => {
    waveform.levels = levels;
    return <div data-testid="waveform" />;
  },
}));
vi.mock("@bb/shared-ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon-name={name} />,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("VoiceRecordingBar", () => {
  it("offers separate add-to-draft and send actions", () => {
    const onConfirm = vi.fn();
    const onSend = vi.fn();
    render(
      <VoiceRecordingBar
        isCompact={false}
        state="recording"
        delivery="insert"
        microphoneWarning={null}
        levels={null}
        submitIcon="CornerDownLeft"
        onConfirm={onConfirm}
        onSend={onSend}
        onCancel={vi.fn()}
      />,
    );
    const cancel = screen.getByRole("button", { name: "Cancel recording" });
    const stop = screen.getByRole("button", { name: "Stop and add to draft" });
    const send = screen.getByRole("button", { name: "Send voice input" });
    expect(screen.getByTestId("waveform")).toBeTruthy();
    expect(
      cancel.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      stop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(stop.querySelector('[data-icon-name="Square"]')).toBeTruthy();
    expect(stop.className).toContain("bg-secondary");
    expect(stop.className).toContain("rounded-md");
    expect(
      send.querySelector('[data-icon-name="CornerDownLeft"]'),
    ).toBeTruthy();
    expect(send.className).toContain("bg-foreground");
    expect(send.className).toContain("rounded-md");
    fireEvent.click(stop);
    fireEvent.click(send);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("disables both completion actions while transcribing but still allows cancellation", () => {
    const onConfirm = vi.fn();
    const onSend = vi.fn();
    const onCancel = vi.fn();
    render(
      <VoiceRecordingBar
        isCompact={false}
        state="transcribing"
        delivery="insert"
        microphoneWarning={null}
        levels={null}
        submitIcon="CornerDownLeft"
        onConfirm={onConfirm}
        onSend={onSend}
        onCancel={onCancel}
      />,
    );

    const confirm = screen.getByRole("button", {
      name: "Transcribing voice input",
    });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    const send = screen.getByRole("button", { name: "Send voice input" });
    expect(send).toHaveProperty("disabled", true);
    expect(confirm.querySelector('[data-icon-name="Spinner"]')).toBeTruthy();
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
    const cancel = screen.getByRole("button", { name: "Cancel transcription" });
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows transcription progress on the action that was chosen", () => {
    const props = {
      isCompact: false,
      levels: null,
      microphoneWarning: null,
      submitIcon: "ArrowUp" as const,
      onConfirm: vi.fn(),
      onSend: vi.fn(),
      onCancel: vi.fn(),
    };
    const { rerender } = render(
      <VoiceRecordingBar state="recording" delivery="insert" {...props} />,
    );
    const send = screen.getByRole("button", { name: "Send voice input" });
    expect(send.querySelector('[data-icon-name="ArrowUp"]')).toBeTruthy();
    rerender(
      <VoiceRecordingBar state="transcribing" delivery="send" {...props} />,
    );

    const sending = screen.getByRole("button", {
      name: "Transcribing and sending",
    });
    expect(sending.querySelector('[data-icon-name="Spinner"]')).toBeTruthy();
    expect(sending.className).toContain("disabled:opacity-100");
    const stop = screen.getByRole("button", { name: "Stop and add to draft" });
    expect(stop.querySelector('[data-icon-name="Spinner"]')).toBeNull();
    expect(stop.className).not.toContain("disabled:opacity-100");
  });

  it("draws a plugin's microphone stream when the plugin passes no levels", () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const source = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    vi.stubGlobal(
      "AudioContext",
      class {
        state = "running";
        resume = vi.fn().mockResolvedValue(undefined);
        close = close;
        createMediaStreamSource = source;
        createAnalyser() {
          return {
            fftSize: 2048,
            disconnect: vi.fn(),
            getFloatTimeDomainData: (samples: Float32Array) =>
              samples.fill(0.2),
          };
        }
      },
    );
    const stream = {} as MediaStream;
    const legacyProps: Record<string, unknown> = {
      isCompact: false,
      state: "recording",
      delivery: "insert",
      microphoneWarning: null,
      stream,
      submitIcon: "ArrowUp",
      onConfirm: vi.fn(),
      onSend: vi.fn(),
      onCancel: vi.fn(),
    };
    const LegacyBar = VoiceRecordingBar as unknown as (
      props: Record<string, unknown>,
    ) => React.ReactNode;
    const view = render(<LegacyBar {...legacyProps} />);

    expect(source).toHaveBeenCalledWith(stream);
    expect(waveform.levels?.read()).toBeCloseTo(0.2);
    view.unmount();
    expect(close).toHaveBeenCalledOnce();
  });
});
