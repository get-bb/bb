// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

vi.mock("./WaveformVisualizer.js", () => ({
  WaveformVisualizer: () => <div data-testid="waveform" />,
}));
vi.mock("@bb/shared-ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon-name={name} />,
}));

afterEach(cleanup);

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
        stream={null}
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
});
