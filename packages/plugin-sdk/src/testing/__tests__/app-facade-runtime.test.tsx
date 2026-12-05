// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  experimental_Icon,
  experimental_useQuestionFormHost,
  useBbContext,
} from "../../app.js";
import { renderSlot } from "../app.js";

interface RuntimeHost {
  __bbPluginRuntime?: unknown;
}

const host = globalThis as RuntimeHost;
const runtimeAtImport = host.__bbPluginRuntime;
const Icon = experimental_Icon;

afterEach(() => {
  cleanup();
  host.__bbPluginRuntime = runtimeAtImport;
});

function ContextProbe() {
  const context = useBbContext();
  return (
    <p>
      <Icon name="Folder" aria-label="folder" />
      {context.projectId}
    </p>
  );
}

describe("@get-bb/plugin-sdk/app without a runtime at import time", () => {
  it("names the missing runtime when a hook runs without one", () => {
    host.__bbPluginRuntime = undefined;
    expect(() => render(<ContextProbe />)).toThrow(
      /useBbContext needs the bb app's plugin runtime/,
    );
  });

  it("gives a form rendered outside a pending interaction no answer shortcuts", () => {
    const chosen: number[] = [];
    function QuestionShortcutProbe() {
      const host = experimental_useQuestionFormHost();
      host.registerChoiceHandler((index) => {
        chosen.push(index);
        return true;
      })();
      return <p>{`${host.shortcuts.size} shortcuts`}</p>;
    }

    expect(
      renderSlot({ component: QuestionShortcutProbe }, {}).getByText(
        "0 shortcuts",
      ),
    ).toBeTruthy();
    expect(chosen).toEqual([]);
  });
});

describe("registered page title test host", () => {
  it("evaluates registered hooks in the slot scope and clears the result on unmount", () => {
    function usePageTitle({ subPath }: { subPath: string }) {
      const { projectId } = useBbContext();
      return { title: `${projectId}/${subPath}` };
    }
    const slot = renderSlot(
      { component: () => null, experimental_usePageTitle: usePageTitle },
      { subPath: "detail" },
      { context: { projectId: "proj_1" } },
    );
    expect(slot.inspection.experimental_pageTitle).toEqual({
      title: "proj_1/detail",
    });
    slot.lifecycle.unmount();
    expect(slot.inspection.experimental_pageTitle).toBeNull();
  });
});
