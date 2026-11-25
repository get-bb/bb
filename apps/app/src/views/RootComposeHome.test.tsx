// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useContext, useLayoutEffect, useRef } from "react";
import { RootComposeHome } from "./RootComposeHome";
import { ComposerMaxHeightContext } from "@/components/promptbox/composer-max-height";
import { registerPaneComposerFocus } from "@/lib/pane-composer-focus";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.bbIosTextScale;
  vi.restoreAllMocks();
});

function ComposerRootProbe() {
  const rootRef = useRef<HTMLDivElement>(null);
  const maxHeight = useContext(ComposerMaxHeightContext);
  useLayoutEffect(
    () => registerPaneComposerFocus(rootRef.current!, () => false),
    [],
  );
  return (
    <div
      ref={rootRef}
      data-testid="composer-root"
      data-max-height={maxHeight}
    />
  );
}

describe("RootComposeHome", () => {
  it("adjusts the measured geometry when iOS Larger Text changes", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 852;
        if (this.dataset.testid === "root-compose-compact-composer") {
          return 188;
        }
        return 0;
      },
    );

    render(
      <RootComposeHome
        isCompact
        composer={<div />}
        compactScrollContent={<div />}
        homepageSections={null}
      />,
    );

    const leadingSpacer = screen.getByTestId(
      "root-compose-compact-leading-spacer",
    );
    const bottomSpacer = screen.getByTestId(
      "root-compose-compact-bottom-spacer",
    );
    expect(leadingSpacer.style.height).toBe("314px");
    expect(bottomSpacer.style.height).toBe("188px");

    document.documentElement.dataset.bbIosTextScale = "3.571";
    await waitFor(() => expect(leadingSpacer.style.height).toBe("60px"));

    delete document.documentElement.dataset.bbIosTextScale;
    await waitFor(() => expect(leadingSpacer.style.height).toBe("314px"));
  });

  it("caps the composer so a tall draft keeps it below the app chrome row", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 480;
        if (this.dataset.testid === "root-compose-compact-composer") {
          return 682;
        }
        if (this.dataset.testid === "composer-root") return 600;
        return 0;
      },
    );

    render(
      <RootComposeHome
        isCompact
        composer={<ComposerRootProbe />}
        compactScrollContent={<div />}
        homepageSections={null}
      />,
    );

    expect(screen.getByTestId("composer-root").dataset.maxHeight).toBe(
      `${480 - 56 - (682 - 600)}`,
    );
  });
});
