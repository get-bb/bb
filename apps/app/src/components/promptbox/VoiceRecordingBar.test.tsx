// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceLevels } from "@bb/shared-ui/lib/voice-levels";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

const waveform = vi.hoisted(() => ({
  levels: undefined as VoiceLevels | null | undefined,
}));

vi.mock("@bb/shared-ui/waveform-visualizer", () => ({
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
