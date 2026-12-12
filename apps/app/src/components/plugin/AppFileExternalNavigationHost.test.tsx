// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppNavigationHostProvider,
  useAppNavigationHost,
  type AppFileExternalOpenIntent,
} from "@/lib/app-navigation-host";
import { AppFileExternalNavigationHost } from "./AppFileExternalNavigationHost";

const openPreferred = vi.hoisted(() => vi.fn());
const recordAccepted = vi.fn();

vi.mock("@/hooks/useLiveFileOpenTargets", () => ({
  useLiveFileOpenTargets: () => ({
    isLoading: false,
    openPathInPreferredFileTarget: openPreferred,
    root: { status: "available", hostId: "host_1", rootPath: "/workspace" },
  }),
}));

function Probe() {
  const navigation = useAppNavigationHost();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          navigation.openFileExternally({
            target: {
              kind: "workspace",
              environmentId: "env_1",
              path: "src/example.ts",
            },
            location: { kind: "line", line: 12, column: 3 },
          })
        }
      >
        Open external
      </button>
      <button
        type="button"
        onClick={() => {
          const firstAccepted = navigation.openFileExternally({
            target: {
              kind: "workspace",
              environmentId: "env_1",
              path: "src/first.ts",
            },
            location: { kind: "line", line: 10, column: 2 },
          });
          const secondAccepted = navigation.openFileExternally({
            target: {
              kind: "workspace",
              environmentId: "env_1",
              path: "src/second.ts",
            },
            location: { kind: "line", line: 20, column: 4 },
          });
          recordAccepted(firstAccepted, secondAccepted);
        }}
      >
        Open two external
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  openPreferred.mockReset();
  openPreferred.mockResolvedValue(true);
  recordAccepted.mockReset();
});

describe("AppFileExternalNavigationHost", () => {
  it("resolves and dispatches an accepted intent through the preferred target", async () => {
    render(
      <AppFileExternalNavigationHost>
        <Probe />
      </AppFileExternalNavigationHost>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open external" }));
    await waitFor(() =>
      expect(openPreferred).toHaveBeenCalledWith({
        columnNumber: 3,
        lineNumber: 12,
        openFilePreview: expect.any(Function),
        path: "/workspace/src/example.ts",
      }),
    );
  });

  it("dispatches queued intents once each in FIFO order", async () => {
    render(
      <AppFileExternalNavigationHost>
        <Probe />
      </AppFileExternalNavigationHost>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open two external" }));

    expect(recordAccepted).toHaveBeenCalledWith(true, true);
    await waitFor(() => expect(openPreferred).toHaveBeenCalledTimes(2));
    expect(openPreferred).toHaveBeenNthCalledWith(1, {
      columnNumber: 2,
      lineNumber: 10,
      openFilePreview: expect.any(Function),
      path: "/workspace/src/first.ts",
    });
    expect(openPreferred).toHaveBeenNthCalledWith(2, {
      columnNumber: 4,
      lineNumber: 20,
      openFilePreview: expect.any(Function),
      path: "/workspace/src/second.ts",
    });
  });

  it("falls back to the preview when the request carries its confirmation", async () => {
    const preview = vi.fn(() => true);

    expect(
      await fallBackFrom({
        target: { kind: "thread-storage", threadId: "thr_1", path: "shot.png" },
        location: { kind: "line", line: 4, column: null },
        openFilePreview: preview,
      }),
    ).toBe(true);
    expect(preview).toHaveBeenCalledWith({
      target: { kind: "thread-storage", threadId: "thr_1", path: "shot.png" },
      location: { kind: "line", line: 4, column: null },
    });
  });

  it("keeps the guidance when the request carries no confirmation", async () => {
    const panePreview = vi.fn(() => true);

    expect(
      await fallBackFrom(
        {
          target: {
            kind: "thread-storage",
            threadId: "thr_1",
            path: "shot.png",
          },
          location: null,
        },
        panePreview,
      ),
    ).toBe(false);
    expect(panePreview).not.toHaveBeenCalled();
  });
});

async function fallBackFrom(
  intent: AppFileExternalOpenIntent,
  panePreview: () => boolean = () => false,
): Promise<boolean> {
  const results: boolean[] = [];
  openPreferred.mockImplementation(
    async (request: { openFilePreview: () => boolean }) => {
      results.push(request.openFilePreview());
    },
  );
  render(
    <AppFileExternalNavigationHost>
      <AppNavigationHostProvider
        capabilities={{ openFilePreview: panePreview }}
      >
        <OpenOnClick intent={intent} />
      </AppNavigationHostProvider>
    </AppFileExternalNavigationHost>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(results).toHaveLength(1));
  cleanup();
  return results[0] ?? false;
}

function OpenOnClick({ intent }: { intent: AppFileExternalOpenIntent }) {
  const navigation = useAppNavigationHost();
  return (
    <button type="button" onClick={() => navigation.openFileExternally(intent)}>
      Open
    </button>
  );
}
