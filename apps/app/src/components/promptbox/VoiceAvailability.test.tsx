// @vitest-environment jsdom
import { useRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { registerComposerPlugin } from "@/test/fixtures/composer-plugin";
import { testTypeaheadConfig } from "@/test/fixtures/composer-search";
import { ControlledComposerBox } from "@/test/fixtures/controlled-composer-box";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { VoiceInputTextarea } from "./VoiceInputTextarea";
import { usePromptVoice } from "./usePromptVoice";

function ThreadComposer() {
  const voice = usePromptVoice(useRef(null), undefined, null);
  return (
    <ControlledComposerBox
      value=""
      mentionRanges={[]}
      onChange={vi.fn()}
      onSubmit={vi.fn()}
      surface="thread"
      mentionMenuPlacement="bottom"
      typeahead={testTypeaheadConfig()}
      voice={voice}
    />
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

it("removes both answer and composer microphones when transcription becomes unavailable", async () => {
  await registerComposerPlugin();
  vi.stubGlobal("MediaRecorder", class {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
  const { queryClient, wrapper } = createQueryClientTestHarness();
  const setAvailable = (voiceTranscriptionEnabled: boolean) =>
    queryClient.setQueryData(
      systemConfigQueryKey(),
      makeSystemConfig({ voiceTranscriptionEnabled }),
    );

  setAvailable(true);
  const view = render(
    <MemoryRouter>
      <TooltipProvider>
        <VoiceInputTextarea value="" onValueChange={vi.fn()} />
        <ThreadComposer />
      </TooltipProvider>
    </MemoryRouter>,
    { wrapper },
  );
  const microphones = () =>
    view.queryAllByRole("button", { name: /voice input/i });
  expect(microphones()).toHaveLength(2);

  setAvailable(false);
  await waitFor(() => expect(microphones()).toHaveLength(0));
  expect(view.getAllByRole("textbox")).toHaveLength(2);
});
