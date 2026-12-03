// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";
import type { TimelineRow } from "@bb/server-contract";
import { systemRow } from "@/test/fixtures/thread-timeline-rows";
import {
  MCP_SIGN_IN_POLL_INTERVAL_MS,
  MCP_SIGN_IN_WAIT_TIMEOUT_MS,
} from "./McpSignInNoticeRow";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const { startMock, completeMock, openUrlMock, toastSuccessMock } = vi.hoisted(
  () => ({
    startMock: vi.fn(),
    completeMock: vi.fn(),
    openUrlMock: vi.fn(),
    toastSuccessMock: vi.fn(),
  }),
);

vi.mock("@/lib/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sdk")>();
  return {
    ...actual,
    sdk: {
      ...actual.sdk,
      threads: {
        ...actual.sdk.threads,
        experimental_mcpSignIn: { start: startMock, complete: completeMock },
      },
    },
  };
});

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: openUrlMock,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: toastSuccessMock, error: vi.fn(), info: vi.fn() },
}));

const AUTH_URL = "https://auth.example/authorize?state=s1";
const CALLBACK_URL = "http://localhost:53682/callback?code=abc&state=s1";
const FALLBACK =
  "If Sign in doesn't work, run /mcp in Claude Code on the machine running this thread and sign in, then send a message.";

function signInNotice(
  mcpSignIn: { scope: string | null; bbSignIn: boolean } = {
    scope: null,
    bbSignIn: true,
  },
  server = "exa",
): TimelineRow {
  const row = systemRow({
    id: "row-mcp-1",
    threadId: "thr_mcp_ui",
    operationKind: "warning",
    title: 'MCP server "exa" needs you to sign in again',
    detail: FALLBACK,
  });
  if (row.systemKind !== "operation" || row.operationKind === "parent-change") {
    throw new Error("Expected a generic operation row");
  }
  return { ...row, mcpSignIn: { server, ...mcpSignIn } };
}

function renderNotice(notice: TimelineRow = signInNotice()) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadTimelineRows
          threadId="thr_mcp_ui"
          timelineRows={[notice]}
          threadRuntimeDisplayStatus="idle"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function completeCalls(): number {
  return completeMock.mock.calls.filter(
    (call) =>
      z.object({ callbackUrl: z.string().optional() }).parse(call[0])
        .callbackUrl === undefined,
  ).length;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
  startMock.mockReset();
  completeMock.mockReset();
  openUrlMock.mockReset();
  toastSuccessMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MCP sign-in notice", () => {
  it("opens the provider's page and finishes with the pasted address", async () => {
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: true });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Open sign-in page/u }),
    );
    expect(openUrlMock).toHaveBeenCalledWith(AUTH_URL);
    expect(startMock).toHaveBeenCalledWith({
      threadId: "thr_mcp_ui",
      server: "exa",
      scope: null,
    });

    fireEvent.change(screen.getByPlaceholderText(/callback\?code/u), {
      target: { value: ` ${CALLBACK_URL} ` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));

    await screen.findByText("Signed in");
    expect(completeMock).toHaveBeenCalledWith({
      threadId: "thr_mcp_ui",
      server: "exa",
      scope: null,
      callbackUrl: CALLBACK_URL,
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Signed in to exa");
  });

  it("checks for a sign-in finished on the thread's machine only while the drawer is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: false });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    await act(() => vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS));
    await waitFor(() => expect(completeCalls()).toBe(1));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(() =>
      vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS * 5),
    );
    expect(completeCalls()).toBe(1);
  });

  it("closes itself when a poll finds the sign-in finished", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: true });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    await act(() => vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS));

    await screen.findByText("Signed in");
    expect(
      screen.queryByRole("button", { name: /Open sign-in page/u }),
    ).toBeNull();
  });

  it("stops checking and offers a restart when the agent session ends mid sign-in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockRejectedValue(
      new Error("The agent session has ended. Start the sign-in again."),
    );
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    await act(() => vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS));

    await screen.findByText(
      "The agent session has ended. Start the sign-in again.",
    );
    expect(
      screen.getByRole("button", { name: "Restart sign-in" }),
    ).toBeTruthy();
    await act(() =>
      vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS * 5),
    );
    expect(completeCalls()).toBe(1);
  });

  it("gives up waiting for a browser that never finishes and restarts on request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: false });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    await act(() =>
      vi.advanceTimersByTimeAsync(
        MCP_SIGN_IN_WAIT_TIMEOUT_MS + MCP_SIGN_IN_POLL_INTERVAL_MS,
      ),
    );

    await screen.findByText(
      "The sign-in to exa didn't finish. Restart sign-in to try again.",
    );
    const polls = completeCalls();
    await act(() =>
      vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS * 5),
    );
    expect(completeCalls()).toBe(polls);

    fireEvent.click(screen.getByRole("button", { name: "Restart sign-in" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    expect(startMock).toHaveBeenCalledTimes(2);
  });

  it("checks once at the deadline, so a sign-in that finished while bb was away still counts", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: false });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    completeMock.mockResolvedValue({ signedIn: true });
    vi.setSystemTime(Date.now() + MCP_SIGN_IN_WAIT_TIMEOUT_MS + 1);
    await act(() => vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS));

    await screen.findByText("Signed in");
    expect(screen.queryByText(/didn't finish/u)).toBeNull();
    expect(toastSuccessMock).toHaveBeenCalledWith("Signed in to exa");
  });

  it("names the environment of a scoped registration on the button and in the drawer", async () => {
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    renderNotice(signInNotice({ scope: "production", bbSignIn: true }));
    expect(screen.getByText("production")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Sign in to exa (environment production)",
      }),
    );

    expect(
      await screen.findByRole("heading", {
        name: "Sign in to exa (environment production)",
      }),
    ).toBeTruthy();
    expect(startMock).toHaveBeenCalledWith({
      threadId: "thr_mcp_ui",
      server: "exa",
      scope: "production",
    });
  });

  it("keeps a long drawer title on one line and names the whole registration", async () => {
    const server =
      "enterprise_identity_management_and_access_governance_production_environment";
    const full = `Sign in to ${server} (environment staging)`;
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    renderNotice(signInNotice({ scope: "staging", bbSignIn: true }, server));

    fireEvent.click(screen.getByRole("button", { name: full }));

    const heading = await screen.findByRole("heading", { name: full });
    expect(heading.classList).toContain("truncate");
    expect(heading.className).not.toMatch(/wrap-anywhere/u);
    expect(heading.getAttribute("title")).toBe(full);
    expect(screen.getByRole("dialog", { name: full })).toBeTruthy();
  });

  it("shows only the notice when the agent can't sign in from bb", () => {
    renderNotice(signInNotice({ scope: null, bbSignIn: false }));

    expect(
      screen.getByText('MCP server "exa" needs you to sign in again'),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sign in to/u })).toBeNull();
  });

  it("drops each wait's abort listener once the wait ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const added = vi.spyOn(AbortSignal.prototype, "addEventListener");
    const removed = vi.spyOn(AbortSignal.prototype, "removeEventListener");
    onTestFinished(() => {
      added.mockRestore();
      removed.mockRestore();
    });
    startMock.mockResolvedValue({ authorizationUrl: AUTH_URL });
    completeMock.mockResolvedValue({ signedIn: false });
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    const unremovedAbortListeners = () =>
      added.mock.calls.filter(([type]) => type === "abort").length -
      removed.mock.calls.filter(([type]) => type === "abort").length;
    await act(() =>
      vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS * 2),
    );
    const before = unremovedAbortListeners();
    const pollsBefore = completeCalls();

    await act(() =>
      vi.advanceTimersByTimeAsync(MCP_SIGN_IN_POLL_INTERVAL_MS * 10),
    );

    const polls = completeCalls() - pollsBefore;
    expect(polls).toBeGreaterThanOrEqual(9);
    expect(unremovedAbortListeners() - before).toBeLessThan(polls / 3);
  });

  it("shows why the sign-in can't start, with the manual fallback and a retry", async () => {
    startMock.mockRejectedValueOnce(
      new Error("This agent can't sign in to MCP servers from bb."),
    );
    renderNotice();

    fireEvent.click(screen.getByRole("button", { name: "Sign in to exa" }));

    await screen.findByText("This agent can't sign in to MCP servers from bb.");
    expect(screen.getByText(FALLBACK)).toBeTruthy();
    startMock.mockResolvedValueOnce({ authorizationUrl: AUTH_URL });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: /Open sign-in page/u });
    expect(startMock).toHaveBeenCalledTimes(2);
  });

  it("ignores a second Sign in while one is starting", async () => {
    startMock.mockReturnValue(new Promise(() => {}));
    renderNotice();
    const trigger = screen.getByRole("button", { name: "Sign in to exa" });

    fireEvent.click(trigger);
    fireEvent.click(trigger);

    expect(startMock).toHaveBeenCalledTimes(1);
  });
});
