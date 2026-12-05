// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import type { PluginInstallJob } from "@bb/server-contract";
import { pluginInstallJobsQueryKey } from "@/hooks/queries/query-keys";
import { AddPluginDialog } from "./AddPluginDialog";

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

const STARTED_JOB: PluginInstallJob = {
  id: "job-1",
  target: {
    kind: "source",
    source: "./plugins/linear",
    selection: { kind: "root" },
  },
  displayName: "Linear",
  state: "queued",
};

const STARTED_JOB_RESPONSE = { ok: true, job: STARTED_JOB };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubFetch(
  installBody: unknown = STARTED_JOB_RESPONSE,
  installStatus = 202,
): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      if (url === "/api/v1/plugins/install") {
        return Response.json(installBody, { status: installStatus });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
  return requests;
}

function renderDialog() {
  const { wrapper } = createQueryClientTestHarness();
  return render(<AddPluginDialog open onOpenChange={() => {}} />, { wrapper });
}

describe("AddPluginDialog", () => {
  it("leads with and submits a pasted GitHub repository URL", async () => {
    const requests = stubFetch();
    renderDialog();
    const source = "https://github.com/acme/bb-plugin-usage";
    const input = screen.getByLabelText("Plugin source") as HTMLInputElement;

    expect(input.placeholder).toBe("https://github.com/owner/bb-plugin-name");
    expect(screen.getByText(/GitHub repository URL/)).toBeTruthy();
    fireEvent.change(input, { target: { value: source } });
    fireEvent.click(screen.getByRole("button", { name: /install plugin/i }));

    await vi.waitFor(() => {
      const post = requests.find(
        (request) => request.url === "/api/v1/plugins/install",
      );
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source,
      });
    });
  });

  it("installs a direct local path in one step behind the full-trust warning", async () => {
    const requests = stubFetch();
    renderDialog();

    expect(screen.getByTestId("full-trust-warning")).toBeTruthy();
    const install = screen.getByRole("button", {
      name: /install plugin/i,
    }) as HTMLButtonElement;
    expect(install.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Plugin source"), {
      target: { value: "./plugins/linear" },
    });
    expect(install.disabled).toBe(false);
    fireEvent.click(install);

    await vi.waitFor(() => {
      const post = requests.find(
        (request) => request.url === "/api/v1/plugins/install",
      );
      expect(post).toBeDefined();
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source: "./plugins/linear",
      });
    });
  });

  it("closes once the server accepts the install and records its job", async () => {
    stubFetch();
    const onOpenChange = vi.fn();
    const { wrapper, queryClient } = createQueryClientTestHarness();
    render(<AddPluginDialog open onOpenChange={onOpenChange} />, { wrapper });

    fireEvent.change(screen.getByLabelText("Plugin source"), {
      target: { value: "./plugins/linear" },
    });
    fireEvent.click(screen.getByRole("button", { name: /install plugin/i }));

    await vi.waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(
      queryClient.getQueryData<PluginInstallJob[]>(pluginInstallJobsQueryKey()),
    ).toEqual([STARTED_JOB]);
  });

  it("keeps the dialog open with the reason when the server refuses to start", async () => {
    stubFetch({ error: "plugin source not found" }, 422);
    const onOpenChange = vi.fn();
    const { wrapper } = createQueryClientTestHarness();
    render(<AddPluginDialog open onOpenChange={onOpenChange} />, { wrapper });
    fireEvent.change(screen.getByLabelText("Plugin source"), {
      target: { value: "./missing" },
    });
    fireEvent.click(screen.getByRole("button", { name: /install plugin/i }));

    await vi.waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "plugin source not found",
      );
    });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
