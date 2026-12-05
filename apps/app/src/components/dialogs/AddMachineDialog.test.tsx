// @vitest-environment jsdom

import { createDeferredPromise } from "@bb/test-helpers";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type { ServerAccessStatus } from "@bb/server-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { Dialog, DialogContent } from "@bb/shared-ui/dialog";
import {
  AddMachineContent,
  AddMachineInline,
  MachineEnrollmentEndedError,
  ManualMachineSetup,
  QuickMachineSetupView,
} from "./AddMachineDialog";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: {
      delete: vi.fn(),
      experimental_create: vi.fn(),
      experimental_getEnrollmentCommand: vi.fn(),
      get: vi.fn(),
      list: vi.fn(),
    },
    system: { config: vi.fn() },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const READY_SERVER_ACCESS: ServerAccessStatus = {
  providers: [
    {
      id: "direct",
      displayName: "Manual",
      description: "Use your own domain or network address.",
      pluginId: null,
      routeKind: "custom",
      availability: {
        status: "available",
        serverUrl: "https://bb.example.com",
      },
      urls: ["https://bb.example.com"],
    },
  ],
  effectiveUrl: "https://bb.example.com",
  urlSource: "setting",
  localNetwork: { bindHost: "127.0.0.1", addresses: [], listenerError: null },
};

beforeEach(() => {
  vi.stubGlobal("crypto", {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    randomUUID: undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const reservedHost: Awaited<ReturnType<typeof sdk.hosts.experimental_create>> =
  {
    id: "host-reserved",
    name: "Manual machine",
    type: "persistent",
    status: "disconnected",
    machineProviderId: "manual",
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "creating",
      suspendedAt: null,
      message: "Waiting for the machine",
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: null,
    lastRejectedProtocolVersion: null,
    route: null,
    createdAt: 1,
    updatedAt: 1,
  };

function stubManualLaunch(configure?: () => void) {
  vi.mocked(sdk.hosts.experimental_create).mockResolvedValue(reservedHost);
  vi.mocked(sdk.hosts.experimental_getEnrollmentCommand).mockResolvedValue({
    command: "bb machine enroll test",
    windowsCommand: "irm windows-command | iex",
    expiresAt: Date.now() + 60_000,
  });
  vi.mocked(sdk.hosts.get).mockImplementation(() => new Promise(() => {}));
  vi.mocked(sdk.hosts.delete).mockResolvedValue({
    ok: true,
    progress: "complete",
    warnings: [],
  });
  configure?.();
}

function renderInDialog(content: ReactNode) {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter>
      <Dialog open modal={false}>
        <DialogContent>{content}</DialogContent>
      </Dialog>
    </MemoryRouter>,
    { wrapper },
  );
}

function setup(configure?: () => void) {
  stubManualLaunch(configure);
  return renderInDialog(
    <ManualMachineSetup serverMachineName={null} onOpenChange={() => {}} />,
  );
}

function renderAddMachineContent(primaryHostId: string | null) {
  stubManualLaunch(() => {
    vi.mocked(sdk.system.config).mockResolvedValue(
      makeSystemConfig({ serverAccess: READY_SERVER_ACCESS, primaryHostId }),
    );
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      makeHost({ id: "host_laptop", name: "MacBook Pro" }),
      makeHost({ id: "host_server", name: "Mac mini" }),
    ]);
  });
  return renderInDialog(<AddMachineContent onOpenChange={() => {}} />);
}

it("names the server machine a new machine depends on", async () => {
  const rendered = renderAddMachineContent("host_server");
  expect(
    await screen.findByText(
      "The new machine will connect to the bb server on Mac mini. Keep that computer on so the new machine can keep working.",
    ),
  ).toBeDefined();
  rendered.unmount();
});

it("does not name a fallback machine when the server has no primary host", async () => {
  const rendered = renderAddMachineContent(null);
  await waitFor(() => expect(sdk.hosts.list).toHaveBeenCalled());
  await screen.findByText("bb machine enroll test");
  expect(
    screen.getByText(
      "The new machine will connect to your bb server. Keep the server machine on so the new machine can keep working.",
    ),
  ).toBeDefined();
  expect(screen.queryByText(/Mac mini|MacBook Pro/u)).toBeNull();
  rendered.unmount();
});

it("cancels a creating manual launch when the dialog content closes", async () => {
  const rendered = setup();
  await screen.findByText("bb machine enroll test");
  rendered.unmount();

  await waitFor(() => {
    expect(sdk.hosts.delete).toHaveBeenCalledWith({
      hostId: "host-reserved",
    });
  });
});

it("retrieves the enrollment command after asynchronous access preparation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rendered = setup(() => {
    vi.mocked(sdk.hosts.experimental_getEnrollmentCommand)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        command: "delayed enrollment command",
        windowsCommand: "irm windows-command | iex",
        expiresAt: Date.now() + 60_000,
      });
    vi.mocked(sdk.hosts.get).mockResolvedValue({
      ...reservedHost,
      connectMachineId: null,
      threadStorageRootPath: null,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(screen.getByText("delayed enrollment command")).toBeDefined();
  expect(sdk.hosts.experimental_getEnrollmentCommand).toHaveBeenCalledTimes(2);
  rendered.unmount();
});

it("marks a previously available command as used when the server withdraws it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rendered = setup(() => {
    vi.mocked(sdk.hosts.experimental_getEnrollmentCommand)
      .mockResolvedValueOnce({
        command: "single-use enrollment command",
        windowsCommand: "irm windows-command | iex",
        expiresAt: Date.now() + 60_000,
      })
      .mockResolvedValue(null);
    vi.mocked(sdk.hosts.get).mockResolvedValue({
      ...reservedHost,
      connectMachineId: null,
      threadStorageRootPath: null,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText("single-use enrollment command")).toBeDefined();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(screen.getByText("Command used")).toBeDefined();
  expect(
    screen.getByRole("button", { name: "Copy" }).hasAttribute("disabled"),
  ).toBe(true);
  rendered.unmount();
});

it("accepts a connection before an enrollment command is returned", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rendered = setup(() => {
    vi.mocked(sdk.hosts.experimental_getEnrollmentCommand).mockResolvedValue(
      null,
    );
    vi.mocked(sdk.hosts.get).mockResolvedValue({
      ...reservedHost,
      connectMachineId: null,
      threadStorageRootPath: null,
      status: "connected",
      lifecycle: { ...reservedHost.lifecycle, phase: "active" },
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(screen.getByText("Manual machine connected")).toBeDefined();
  rendered.unmount();
  expect(sdk.hosts.delete).not.toHaveBeenCalled();
});

it("cancels the reserved host while enrollment command preparation is pending", async () => {
  const pending = createDeferredPromise<null>();
  const rendered = setup(() => {
    vi.mocked(sdk.hosts.experimental_getEnrollmentCommand).mockReturnValue(
      pending.promise,
    );
  });
  await waitFor(() =>
    expect(sdk.hosts.experimental_getEnrollmentCommand).toHaveBeenCalledOnce(),
  );
  const request = vi.mocked(sdk.hosts.experimental_getEnrollmentCommand).mock
    .calls[0]![0];
  rendered.unmount();
  expect(request.signal?.aborted).toBe(true);
  await waitFor(() =>
    expect(sdk.hosts.delete).toHaveBeenCalledWith({ hostId: reservedHost.id }),
  );
  pending.resolve(null);
  expect(sdk.hosts.experimental_create).toHaveBeenCalledOnce();
});

it("reuses the launch key on retry and replaces it on regeneration without randomUUID", async () => {
  const rendered = setup(() => {
    vi.mocked(sdk.hosts.experimental_create).mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    vi.mocked(sdk.hosts.experimental_getEnrollmentCommand).mockResolvedValue({
      command: "expired enrollment command",
      windowsCommand: "irm windows-command | iex",
      expiresAt: Date.now() - 1_000,
    });
  });
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("expired enrollment command");
  const requests = vi.mocked(sdk.hosts.experimental_create).mock.calls;
  expect(requests).toHaveLength(2);
  const firstKey = requests[0]![0].key;
  expect(firstKey).toEqual(expect.any(String));
  expect(firstKey?.length).toBeGreaterThan(0);
  expect(requests[1]![0].key).toBe(firstKey);

  fireEvent.click(
    screen.getByRole("button", { name: "Generate a new command" }),
  );
  await waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[2]![0].key).toEqual(expect.any(String));
  expect(requests[2]![0].key).not.toBe(firstKey);
  expect(sdk.hosts.delete).toHaveBeenCalledWith({ hostId: reservedHost.id });
  await screen.findByText("expired enrollment command");
  rendered.unmount();
});

it.each([
  ["dialog", "ManualMachineSetup"],
  ["inline", "AddMachineInline"],
] as const)(
  "reports enrollment failures from the %s setup but not its own close",
  async (_surface, component) => {
    const failure = new Error("Connection lost");
    stubManualLaunch(() => {
      vi.mocked(sdk.hosts.experimental_create).mockRejectedValueOnce(failure);
    });
    const onEnrollmentFailed = vi.fn();
    const rendered = renderInDialog(
      component === "AddMachineInline" ? (
        <AddMachineInline onEnrollmentFailed={onEnrollmentFailed} />
      ) : (
        <ManualMachineSetup
          serverMachineName={null}
          onOpenChange={() => {}}
          onEnrollmentFailed={onEnrollmentFailed}
        />
      ),
    );
    await waitFor(() =>
      expect(onEnrollmentFailed).toHaveBeenCalledExactlyOnceWith(failure),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("bb machine enroll test");
    rendered.unmount();
    await waitFor(() => expect(sdk.hosts.delete).toHaveBeenCalled());
    expect(onEnrollmentFailed).toHaveBeenCalledOnce();
  },
);

it("reports a machine whose setup ended without connecting as ended", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const onEnrollmentFailed = vi.fn();
  stubManualLaunch(() => {
    vi.mocked(sdk.hosts.get).mockResolvedValue({
      ...reservedHost,
      connectMachineId: null,
      threadStorageRootPath: null,
      lifecycle: { ...reservedHost.lifecycle, phase: "destroyed" },
    });
  });
  renderInDialog(
    <ManualMachineSetup
      serverMachineName={null}
      onOpenChange={() => {}}
      onEnrollmentFailed={onEnrollmentFailed}
    />,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(onEnrollmentFailed).toHaveBeenCalledExactlyOnceWith(
    expect.any(MachineEnrollmentEndedError),
  );
});

it("shows the enrollment command inline", async () => {
  stubManualLaunch();
  const { wrapper } = createQueryClientTestHarness();
  render(
    <MemoryRouter>
      <AddMachineInline />
    </MemoryRouter>,
    { wrapper },
  );

  await screen.findByText("bb machine enroll test");
  screen.getByText("On the other machine, run:");
  screen.getByText("Waiting for it to connect…");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("list", { name: "Routes" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Windows" }));
  screen.getByText("irm windows-command | iex");
  expect(screen.queryByText("bb machine enroll test")).toBeNull();
});

it("replaces the waiting line once the machine connects", () => {
  render(
    <QuickMachineSetupView
      command={{
        value: "bb machine enroll test",
        windowsValue: "irm windows-command | iex",
        expiresAt: Date.now() + 60_000,
        unavailable: false,
      }}
      connectedHost={makeHost({ id: "host_new", name: "Studio Mac" })}
      errorMessage={null}
      onRetry={() => {}}
      onRegenerate={() => {}}
    />,
  );

  screen.getByText("Studio Mac connected");
  expect(screen.queryByText("Waiting for it to connect…")).toBeNull();
});
