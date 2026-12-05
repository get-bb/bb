import { RuntimeRequestId, ThreadId } from "@bb-box/agents-shared/types";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

vi.mock(import("./ChatMarkdown"), async (importOriginal) => ({
  ...(await importOriginal()),
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { render } from "../../test/render";
import "../index.css";

import { ComposerPendingUserInputPanel } from "./chat/ComposerPendingUserInputPanel";
import { PanelAnimationsPreview } from "./settings/PanelAnimationsPreview";

// agents: a keyboard user sees where she is. Tailwind's `outline-none` leaves
// `--tw-outline-style: none`, which `focus-visible:outline-2` reads: a ring with a width and a
// colour but no style draws nothing. Each control here says `focus-visible:outline-solid`.
async function tabUntil(
  container: HTMLElement,
  matches: (element: Element) => boolean,
) {
  container.querySelector<HTMLButtonElement>("[data-before]")!.focus();
  for (let step = 0; step < 6 && !matches(document.activeElement!); step++)
    await userEvent.tab();
  const target = document.activeElement as HTMLElement;
  expect(matches(target)).toBe(true);
  expect(target.matches(":focus-visible")).toBe(true);
  return target;
}

const ringOf = (target: HTMLElement) => {
  const style = getComputedStyle(target);
  return { style: style.outlineStyle, width: style.outlineWidth };
};

const withBefore = (children: ReactNode) => (
  <div>
    <button type="button" data-before>
      before
    </button>
    {children}
  </div>
);

const question = {
  requestId: RuntimeRequestId.make("question-ring"),
  dismissible: false,
  questions: [
    {
      id: "question-0",
      header: "Approach",
      question: "How should it be done?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: false,
    },
  ],
};

describe("Outline focus rings", () => {
  it("on a question's toggle and its options", async () => {
    await using screen = await render(
      withBefore(
        <ComposerPendingUserInputPanel
          pendingUserInputs={[question]}
          cwd="/repo"
          threadRef={{ threadId: ThreadId.make("t") }}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={() => {}}
          onAdvance={() => {}}
          onDismiss={() => {}}
        />,
      ),
      { router: false },
    );
    const toggle = await tabUntil(screen.container, (element) =>
      element.hasAttribute("data-pending-user-input-toggle"),
    );
    expect(ringOf(toggle)).toEqual({ style: "solid", width: "2px" });
    const option = await tabUntil(screen.container, (element) =>
      Boolean(element.textContent?.includes("Incremental")),
    );
    expect(ringOf(option)).toEqual({ style: "solid", width: "2px" });
  });

  it("on Appearance's panel animation preview", async () => {
    await using screen = await render(
      withBefore(<PanelAnimationsPreview durationMs={200} />),
      {
        router: false,
      },
    );
    const preview = await tabUntil(
      screen.container,
      (element) =>
        element.getAttribute("aria-label") === "Replay panel animation preview",
    );
    expect(ringOf(preview)).toEqual({ style: "solid", width: "2px" });
  });
});
