// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import {
  KEYBOARD_OPEN_MIN_SHRINK_PX,
  SHELL_SAFE_AREA_BOTTOM_PROPERTY,
  useMobileVisualViewportHeight,
} from "./useMobileVisualViewportHeight";

class FakeVisualViewport extends EventTarget implements VisualViewport {
  height = 500;
  offsetLeft = 0;
  offsetTop = 20;
  onresize = null;
  onscroll = null;
  pageLeft = 0;
  pageTop = 0;
  scale = 1;
  width = 390;
}

function VisualViewportShell({
  shellKey = "initial",
  portaledShelf = false,
  restoreImmediatelyOnKeyboardDismissal = true,
}: {
  shellKey?: string;
  portaledShelf?: boolean;
  restoreImmediatelyOnKeyboardDismissal?: boolean;
}) {
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  useMobileVisualViewportHeight(shell, restoreImmediatelyOnKeyboardDismissal);
  return (
    <div>
      <div key={shellKey} ref={setShell} data-testid="shell">
        <textarea data-testid="editor" />
        <textarea data-testid="other-editor" />
      </div>
      {portaledShelf ? (
        <CompactSecondaryPanelShelf
          open
          onClose={vi.fn()}
          srLabel="Thread details"
        >
          <div />
        </CompactSecondaryPanelShelf>
      ) : null}
    </div>
  );
}

function withFakeVisualViewport(
  visualViewport: FakeVisualViewport,
  run: () => Promise<void> | void,
) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    window,
    "visualViewport",
  );
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: visualViewport,
  });
  const restore = () => {
    if (originalDescriptor) {
      Object.defineProperty(window, "visualViewport", originalDescriptor);
    } else {
      Reflect.deleteProperty(window, "visualViewport");
    }
  };
  try {
    const result = run();
    if (result instanceof Promise) {
      return result.finally(restore);
    }
    restore();
  } catch (error) {
    restore();
    throw error;
  }
}

function withElementClientHeight(
  element: HTMLElement,
  getHeight: () => number,
  run: () => Promise<void> | void,
) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    element,
    "clientHeight",
  );
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: getHeight,
  });
  const restore = () => {
    if (originalDescriptor) {
      Object.defineProperty(element, "clientHeight", originalDescriptor);
    } else {
      Reflect.deleteProperty(element, "clientHeight");
    }
  };
  try {
    const result = run();
    if (result instanceof Promise) {
      return result.finally(restore);
    }
    restore();
  } catch (error) {
    restore();
    throw error;
  }
}

async function flushScheduledViewportPass() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });
  });
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useMobileVisualViewportHeight", () => {
  it("keeps the current shell above the keyboard after navigation replaces it", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    visualViewport.height = 874;
    await withElementClientHeight(
      document.body,
      () => 874,
      async () => {
        await withFakeVisualViewport(visualViewport, async () => {
          const { rerender, unmount } = render(<VisualViewportShell />);
          const previousShell = screen.getByTestId("shell");
          rerender(<VisualViewportShell shellKey="thread" />);
          const currentShell = screen.getByTestId("shell");

          act(() => {
            screen.getByTestId("editor").focus();
            visualViewport.height = 539;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(currentShell.style.height).toBe("539px"));
          expect(previousShell.isConnected).toBe(false);
          expect(previousShell.style.height).toBe("");

          act(() => {
            screen.getByTestId("editor").blur();
            visualViewport.height = 874;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(currentShell.style.height).toBe(""));
          unmount();
          expect(
            document.body.style.getPropertyValue("--bb-shell-height"),
          ).toBe("");
        });
      },
    );
  });

  it("publishes the corrected height where a body-portaled panel can inherit it", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 560,
      async () => {
        await withFakeVisualViewport(visualViewport, async () => {
          const { unmount } = render(<VisualViewportShell portaledShelf />);
          const shelf = await screen.findByTestId("secondary-panel-shelf");

          expect(shelf.parentElement).toBe(document.body);
          expect(shelf.className).toContain("h-(--bb-shell-height)");
          await waitFor(() =>
            expect(
              document.body.style.getPropertyValue("--bb-shell-height"),
            ).toBe("500px"),
          );

          unmount();
          expect(
            document.body.style.getPropertyValue("--bb-shell-height"),
          ).toBe("");
        });
      },
    );
  });

  it("keeps the app shell bottom aligned with visual viewport changes", async () => {
    const visualViewport = new FakeVisualViewport();
    await withFakeVisualViewport(visualViewport, async () => {
      const { unmount } = render(<VisualViewportShell />);
      const shell = screen.getByTestId("shell");
      const viewportStyleRoot = document.body;
      expect(shell.style.top).toBe("20px");
      expect(shell.style.height).toBe("500px");
      expect(
        viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
      ).toBe("500px");

      act(() => {
        visualViewport.height = 300;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("300px"));
      expect(
        viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
      ).toBe("300px");

      unmount();
      expect(shell.style.top).toBe("");
      expect(shell.style.height).toBe("");
      expect(
        viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
      ).toBe("");
    });
  });

  it("corrects an embedded browser only when its layout fails to resize", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    let shellContainingBlockHeight = 500;
    await withElementClientHeight(
      document.documentElement,
      () => visualViewport.height,
      async () =>
        withElementClientHeight(
          document.body,
          () => shellContainingBlockHeight,
          async () =>
            withFakeVisualViewport(visualViewport, async () => {
              render(
                <VisualViewportShell
                  restoreImmediatelyOnKeyboardDismissal={false}
                />,
              );
              const shell = screen.getByTestId("shell");
              const viewportStyleRoot = document.body;
              const editor = screen.getByTestId("editor");
              expect(shell.style.top).toBe("");
              expect(shell.style.height).toBe("");
              expect(
                viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
              ).toBe("");

              act(() => {
                shellContainingBlockHeight = 560;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe("500px"));
              expect(shell.style.top).toBe("0px");
              expect(
                viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
              ).toBe("500px");

              act(() => {
                shellContainingBlockHeight = 500;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe(""));
              expect(
                viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
              ).toBe("");

              act(() => {
                visualViewport.height = 300;
                visualViewport.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe("300px"));
              expect(shell.style.top).toBe("0px");
              expect(
                viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
              ).toBe("300px");

              act(() => editor.focus());
              act(() => editor.blur());
              expect(shell.style.height).toBe("300px");

              act(() => {
                shellContainingBlockHeight = 300;
                window.dispatchEvent(new Event("resize"));
              });
              await waitFor(() => expect(shell.style.height).toBe(""));
              expect(shell.style.top).toBe("");
              expect(
                viewportStyleRoot.style.getPropertyValue("--bb-shell-height"),
              ).toBe("");
            }),
        ),
    );
  });

  it("compensates when Safari leaves the visual viewport panned", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      expect(window.scrollTo).not.toHaveBeenCalled();

      act(() => {
        visualViewport.offsetTop = 340;
        visualViewport.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith(0, 0));
      expect(screen.getByTestId("shell").style.top).toBe("340px");
      expect(screen.getByTestId("shell").style.height).toBe("500px");
    });
  });

  it("restores the shell immediately when keyboard focus leaves", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const shell = screen.getByTestId("shell");
      const editor = screen.getByTestId("editor");

      act(() => {
        visualViewport.height = 300;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("300px"));

      act(() => editor.focus());
      act(() => editor.blur());
      expect(shell.style.height).toBe("");
      expect(shell.style.top).toBe("");

      act(() => {
        visualViewport.height = 500;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("500px"));
      expect(shell.style.top).toBe("0px");
    });
  });

  describe("when Safari reports the old height first and recovers without an event", () => {
    const openKeyboard = async (
      run: (viewport: {
        editor: HTMLElement;
        shell: HTMLElement;
        resize: (height: number) => void;
        recoverSilently: (height: number) => void;
        unmount: () => void;
      }) => Promise<void>,
    ) => {
      const visualViewport = new FakeVisualViewport();
      visualViewport.height = 852;
      visualViewport.offsetTop = 0;
      const resize = (height: number) => {
        visualViewport.height = height;
        visualViewport.dispatchEvent(new Event("resize"));
      };
      await withElementClientHeight(
        document.body,
        () => 852,
        () =>
          withFakeVisualViewport(visualViewport, async () => {
            const { unmount } = render(<VisualViewportShell />);
            const editor = screen.getByTestId("editor");
            act(() => {
              editor.focus();
              resize(552);
            });
            await flushScheduledViewportPass();
            const shell = screen.getByTestId("shell");
            expect(shell.style.height).toBe("552px");
            await run({
              editor,
              shell,
              resize,
              recoverSilently: (height) => {
                visualViewport.height = height;
              },
              unmount,
            });
          }),
      );
    };

    it.each([
      ["full height", 852, ""],
      ["a shorter viewport", 830, "830px"],
    ])(
      "follows the viewport back to %s after the editor lost focus",
      async (_name, height, expected) => {
        await openKeyboard(
          async ({ editor, shell, resize, recoverSilently }) => {
            act(() => {
              editor.blur();
              resize(552);
            });
            await flushScheduledViewportPass();
            expect(shell.style.height).toBe("552px");

            recoverSilently(height);

            await waitFor(() => expect(shell.style.height).toBe(expected));
            expect(
              document.body.style.getPropertyValue("--bb-shell-height"),
            ).toBe(expected);
          },
        );
      },
    );

    it("follows the viewport while the editor keeps focus", async () => {
      await openKeyboard(async ({ shell, resize, recoverSilently }) => {
        resize(552);
        await flushScheduledViewportPass();

        recoverSilently(852);

        await waitFor(() => expect(shell.style.height).toBe(""));
      });
    });

    it("follows the viewport when the keyboard opens and the resize reports the old height", async () => {
      const visualViewport = new FakeVisualViewport();
      visualViewport.height = 852;
      visualViewport.offsetTop = 0;
      await withElementClientHeight(
        document.body,
        () => 852,
        () =>
          withFakeVisualViewport(visualViewport, async () => {
            render(<VisualViewportShell />);
            act(() => {
              screen.getByTestId("editor").focus();
              visualViewport.dispatchEvent(new Event("resize"));
            });
            await flushScheduledViewportPass();
            const shell = screen.getByTestId("shell");
            expect(shell.style.height).toBe("");

            visualViewport.height = 516;

            await waitFor(() => expect(shell.style.height).toBe("516px"));
            expect(
              document.body.style.getPropertyValue("--bb-shell-height"),
            ).toBe("516px");
          }),
      );
    });

    it("keeps the keyboard height when an editor is focused again at once", async () => {
      await openKeyboard(async ({ editor, shell }) => {
        act(() => {
          editor.blur();
          screen.getByTestId("other-editor").focus();
        });
        await flushScheduledViewportPass();
        await flushScheduledViewportPass();
        expect(shell.style.height).toBe("552px");
      });
    });

    it("leaves nothing behind when it unmounts while still watching", async () => {
      await openKeyboard(async ({ recoverSilently, unmount }) => {
        unmount();
        recoverSilently(700);
        await flushScheduledViewportPass();
        await flushScheduledViewportPass();
        expect(document.body.style.getPropertyValue("--bb-shell-height")).toBe(
          "",
        );
      });
    });

    it("stops watching an open keyboard after a moment", async () => {
      vi.useFakeTimers({
        toFake: [
          "performance",
          "requestAnimationFrame",
          "cancelAnimationFrame",
        ],
      });
      try {
        const visualViewport = new FakeVisualViewport();
        visualViewport.offsetTop = 0;
        await withElementClientHeight(
          document.body,
          () => 852,
          () =>
            withFakeVisualViewport(visualViewport, async () => {
              render(<VisualViewportShell />);
              act(() => {
                screen.getByTestId("editor").focus();
                visualViewport.height = 552;
                visualViewport.dispatchEvent(new Event("resize"));
                vi.advanceTimersByTime(1_000);
              });
              expect(vi.getTimerCount()).toBe(1);
              act(() => {
                vi.advanceTimersByTime(1_000);
              });
              expect(vi.getTimerCount()).toBe(0);
              expect(screen.getByTestId("shell").style.height).toBe("552px");
            }),
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("keeps the shortened shell when focus moves between keyboard targets", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const shell = screen.getByTestId("shell");
      const editor = screen.getByTestId("editor");
      const otherEditor = screen.getByTestId("other-editor");

      act(() => {
        visualViewport.height = 300;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("300px"));

      act(() => editor.focus());
      act(() => otherEditor.focus());

      expect(shell.style.height).toBe("300px");
      expect(shell.style.transition).toBe("");
    });
  });

  it("collapses the bottom safe-area inset while the keyboard is open", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const viewportStyleRoot = document.body;
      const editor = screen.getByTestId("editor");
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");

      act(() => {
        editor.focus();
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");

      act(() => {
        visualViewport.height = 500 - KEYBOARD_OPEN_MIN_SHRINK_PX;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("0px");

      act(() => {
        editor.blur();
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
    });
  });

  it("does not collapse the inset for a URL bar that only shrinks a little", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const viewportStyleRoot = document.body;
      act(() => {
        screen.getByTestId("editor").focus();
      });
      await flushScheduledViewportPass();
      act(() => {
        visualViewport.height = 500 - (KEYBOARD_OPEN_MIN_SHRINK_PX - 1);
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(
        viewportStyleRoot.style.getPropertyValue(
          SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        ),
      ).toBe("");
    });
  });

  it("leaves pinch-zoom pans alone", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const shell = screen.getByTestId("shell");

      act(() => {
        visualViewport.scale = 2;
        visualViewport.offsetTop = 340;
        visualViewport.dispatchEvent(new Event("scroll"));
      });
      await waitFor(() => expect(shell.style.height).toBe(""));
      expect(shell.style.top).toBe("");
      expect(window.scrollTo).not.toHaveBeenCalled();
    });
  });

  it("writes shell geometry only when a pass computes new values", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withFakeVisualViewport(visualViewport, async () => {
      render(<VisualViewportShell />);
      const shell = screen.getByTestId("shell");
      const viewportStyleRoot = document.body;
      expect(shell.style.height).toBe("500px");
      const setShellHeightProperty = vi.spyOn(
        viewportStyleRoot.style,
        "setProperty",
      );

      act(() => {
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await flushScheduledViewportPass();
      expect(setShellHeightProperty).not.toHaveBeenCalled();

      act(() => {
        visualViewport.height = 480;
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(shell.style.height).toBe("480px"));
      expect(setShellHeightProperty).toHaveBeenCalledTimes(1);
    });
  });

  it("reads the containing block only when the layout viewport can change", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    let containingBlockReads = 0;
    await withElementClientHeight(
      document.body,
      () => {
        containingBlockReads += 1;
        return 800;
      },
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell />);
          const shell = screen.getByTestId("shell");
          expect(shell.style.height).toBe("500px");
          const readsAfterMount = containingBlockReads;

          act(() => {
            visualViewport.offsetTop = 40;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await waitFor(() => expect(shell.style.top).toBe("40px"));
          act(() => {
            visualViewport.height = 460;
            visualViewport.dispatchEvent(new Event("resize"));
          });
          await waitFor(() => expect(shell.style.height).toBe("460px"));
          expect(containingBlockReads).toBe(readsAfterMount);

          act(() => {
            window.dispatchEvent(new Event("resize"));
          });
          await waitFor(() =>
            expect(containingBlockReads).toBe(readsAfterMount + 1),
          );
        }),
    );
  });

  it("runs a geometry pass when an editor is focused programmatically", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 500,
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell />);
          const shell = screen.getByTestId("shell");
          const editor = screen.getByTestId("editor");
          expect(shell.style.height).toBe("");

          visualViewport.height = 300;
          act(() => editor.focus());
          await waitFor(() => expect(shell.style.height).toBe("300px"));
        }),
    );
  });

  it("ignores visual viewport pans without a keyboard or an applied override", async () => {
    const visualViewport = new FakeVisualViewport();
    visualViewport.offsetTop = 0;
    await withElementClientHeight(
      document.body,
      () => 500,
      async () =>
        withFakeVisualViewport(visualViewport, async () => {
          render(<VisualViewportShell />);
          const shell = screen.getByTestId("shell");
          const editor = screen.getByTestId("editor");
          expect(shell.style.height).toBe("");

          act(() => {
            visualViewport.offsetTop = 340;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await flushScheduledViewportPass();
          expect(window.scrollTo).not.toHaveBeenCalled();
          expect(shell.style.top).toBe("");

          visualViewport.offsetTop = 0;
          act(() => editor.focus());
          await flushScheduledViewportPass();
          expect(shell.style.top).toBe("");
          act(() => {
            visualViewport.offsetTop = 340;
            visualViewport.dispatchEvent(new Event("scroll"));
          });
          await waitFor(() => expect(shell.style.top).toBe("340px"));
          expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
        }),
    );
  });
});
