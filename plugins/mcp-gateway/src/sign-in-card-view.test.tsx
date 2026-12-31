// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp } from "@get-bb/plugin/bb-only/testing/app";
import { renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import {
  SIGN_IN_CHANGED,
  gatewayMethod,
  gatewayRpc,
} from "./testing/gateway-app.js";

const app = await loadPluginApp(() => import("../app"), {
  pluginId: "bb--mcp-gateway",
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const payload = {
  connectionId: "mcpc_notes",
  name: "Notes",
  address: "notes.example/mcp",
  reason: "An agent in this thread wants to use notes__search.",
  need: "sign_in",
};

function card() {
  const found = app.pendingInteractions.find(
    (candidate) => candidate.id === "sign-in",
  );
  if (found === undefined) throw new Error("no sign-in renderer");
  return found;
}

function render(
  rpc: Record<string, (input: unknown) => unknown>,
  answers: unknown[] = [],
  cancelled: { count: number } = { count: 0 },
  shown: unknown = payload,
) {
  return renderSlot(
    card(),
    {
      interaction: {
        id: "pint_signin",
        threadId: "thr_1",
        title: "Sign in to Notes",
        payload: shown as never,
        createdAt: 0,
        expiresAt: null,
      },
      submit: async (value: unknown) => {
        answers.push(value);
      },
      cancel: async () => {
        cancelled.count += 1;
      },
    },
    {
      rpc: gatewayRpc({
        connectionsList: () => ({ connections: [], projects: [] }),
        ...rpc,
      }),
    },
  );
}

describe("the sign-in card", () => {
  it.each([
    ["to read the notes", "to read the notes. bb keeps"],
    ["  to read the notes  ", "to read the notes. bb keeps"],
    ["Is this fine?", "Is this fine? bb keeps"],
    ['It said "read the notes."', 'It said "read the notes." bb keeps'],
    ["   ", "bb keeps"],
  ])("ends the agent's reason %j as a sentence", (reason, start) => {
    const slot = render({}, [], { count: 0 }, { ...payload, reason });
    const line = slot.getByText(
      /bb keeps the token; the agent never sees it\./u,
    );
    expect(line.textContent?.trim().startsWith(start)).toBe(true);
    expect(line.textContent).not.toMatch(/\.\. |\?\. /u);
  });

  it("opens the sign-in page and answers once the sign-in comes back", async () => {
    const answers: unknown[] = [];
    const slot = render(
      {
        connectionsSignIn: () => ({
          status: "open",
          authorizationUrl: "https://auth.example/authorize?x=1",
          expiresAt: 1,
        }),
      },
      answers,
    );
    slot.getByText("Sign in to Notes", { selector: "p" });
    slot.getByText(/wants to use notes__search/u);
    fireEvent.click(slot.getByRole("button", { name: /Sign in to Notes/u }));
    await slot.findByText("Finish signing in in the tab that opened.");
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "openUrl",
      url: "https://auth.example/authorize?x=1",
    });
    expect(slot.inspection.rpcCalls).toContainEqual(
      expect.objectContaining({
        method: gatewayMethod("connectionsSignIn"),
        input: expect.objectContaining({ connection: "mcpc_notes" }),
      }),
    );
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_other",
      outcome: "signed_in",
      message: null,
    });
    expect(answers).toEqual([]);
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("shows a failed sign-in, and Not now dismisses the card", async () => {
    const cancelled = { count: 0 };
    const slot = render({}, [], cancelled);
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_notes",
      outcome: "failed",
      message: "The service said no.",
    });
    await slot.findByText("The service said no.");
    fireEvent.click(slot.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(cancelled.count).toBe(1));
  });

  it("answers at once when the connection is already signed in", async () => {
    const answers: unknown[] = [];
    render(
      {
        connectionsList: () => ({
          connections: [
            {
              id: "mcpc_notes",
              slug: "notes",
              name: "Notes",
              transport: "http",
              url: "https://notes.example/mcp",
              command: null,
              launch: null,
              era: "auto",
              enabled: true,
              homeProjectId: null,
              headerNames: [],
              createdBy: "user",
              importedFrom: null,
              createdAt: 1,
              updatedAt: 1,
              signIn: {
                issuer: "https://auth.notes.example",
                scope: null,
                expiresAt: null,
                renews: true,
                signedInAt: 1,
                needsMoreAccess: false,
                organization: false,
              },
              needsSignIn: false,
              signInEndedAt: null,
              machine: null,
              authorizationServer: null,
              organization: null,
              projects: [],
            },
          ],
          projects: [],
        }),
      },
      answers,
    );
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("points to Settings when the service will not register bb", async () => {
    const slot = render({
      connectionsSignIn: () => ({
        status: "needs_client",
        message: "Notes does not let bb register itself.",
        redirectUri: "https://bb.example/cb",
      }),
    });
    fireEvent.click(slot.getByRole("button", { name: /Sign in to Notes/u }));
    await slot.findByText("Notes does not let bb register itself.");
    fireEvent.click(
      slot.getByRole("button", { name: "Use your own OAuth app in Settings" }),
    );
    expect(slot.inspection.navigateCalls).toContainEqual(
      expect.objectContaining({ method: "experimental_toSettings" }),
    );
  });

  it("omits origin and opens the paste form when bb is opened over plain http on another host", async () => {
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      origin: "http://10.0.0.11:38886",
    });
    const answers: unknown[] = [];
    const pasted: unknown[] = [];
    const slot = render(
      {
        connectionsSignIn: () => ({
          status: "open",
          authorizationUrl: "https://auth.example/authorize?x=1",
          expiresAt: 1,
        }),
        connectionsFinishSignIn: (input) => {
          pasted.push(input);
          return { connection: "mcpc_notes" };
        },
      },
      answers,
    );
    fireEvent.click(slot.getByRole("button", { name: /Sign in to Notes/u }));
    await slot.findByText(
      "Finish signing in in the tab that opened, then paste the address it ends on below.",
    );
    expect(slot.inspection.rpcCalls).toContainEqual({
      method: gatewayMethod("connectionsSignIn"),
      input: { connection: "mcpc_notes" },
    });
    fireEvent.change(
      slot.getByLabelText("Paste the address the browser ended on"),
      { target: { value: "not-a-url" } },
    );
    fireEvent.click(slot.getByRole("button", { name: "Finish" }));
    expect((await slot.findByRole("alert")).textContent).toContain(
      "starting with http",
    );
    expect(pasted).toEqual([]);

    fireEvent.change(
      slot.getByLabelText("Paste the address the browser ended on"),
      { target: { value: "http://127.0.0.1:38886/cb?code=c&state=s" } },
    );
    fireEvent.click(slot.getByRole("button", { name: "Finish" }));
    await waitFor(() =>
      expect(pasted).toEqual([
        { callbackUrl: "http://127.0.0.1:38886/cb?code=c&state=s" },
      ]),
    );
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("returns to idle when a pasted callback emits a terminal realtime failure before RPC rejection", async () => {
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      origin: "http://10.0.0.11:38886",
    });
    let rejectFinish!: (error: Error) => void;
    const slot = render({
      connectionsSignIn: () => ({
        status: "open",
        authorizationUrl: "https://auth.example/authorize?x=1",
        expiresAt: 1,
      }),
      connectionsFinishSignIn: () =>
        new Promise((_resolve, reject) => {
          rejectFinish = reject;
        }),
    });
    fireEvent.click(slot.getByRole("button", { name: /Sign in to Notes/u }));
    const input = await slot.findByLabelText(
      "Paste the address the browser ended on",
    );
    fireEvent.change(input, {
      target: {
        value: "http://127.0.0.1:38886/cb?error=access_denied&state=s",
      },
    });
    fireEvent.click(slot.getByRole("button", { name: "Finish" }));

    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_notes",
      outcome: "failed",
      message: "Notes refused the sign-in.",
    });
    rejectFinish(new Error("Notes refused the sign-in."));

    await slot.findByRole("button", { name: /Sign in to Notes/u });
    expect(
      slot.queryByLabelText("Paste the address the browser ended on"),
    ).toBeNull();
    expect((await slot.findByRole("alert")).textContent).toContain(
      "Notes refused the sign-in.",
    );
  });

  it("says so when the request is malformed", () => {
    const slot = render({}, [], { count: 0 }, { nope: true });
    slot.getByText("This sign-in request is invalid.");
  });

  it("lets the person, not the agent, choose the authorization server", async () => {
    const answers: unknown[] = [];
    const B = "https://login.example/tenants/notes";
    const slot = render(
      {
        connectionsSignIn: (input) =>
          (input as { authorizationServer?: string }).authorizationServer ===
          undefined
            ? {
                status: "choose_server",
                message:
                  "Notes lists 2 authorization servers. Choose where to sign in.",
                options: [
                  {
                    url: "https://auth.notes.example",
                    label: "https://auth.notes.example",
                  },
                  { url: B, label: B },
                ],
                current: null,
                previous: null,
                resourceName: null,
              }
            : {
                status: "open",
                authorizationUrl: "https://login.example/authorize?x=1",
                expiresAt: 1,
              },
      },
      answers,
    );
    fireEvent.click(slot.getByRole("button", { name: /Sign in to Notes/u }));
    await slot.findByText(
      "Notes lists 2 authorization servers. Choose where to sign in.",
    );
    expect(slot.inspection.navigateCalls).toEqual([]);
    expect(
      slot
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-checked")),
    ).toEqual(["false", "false"]);
    const button = slot.getByRole("button", { name: /Sign in to Notes/u });
    expect(
      slot.getAllByRole("radio")[1]?.compareDocumentPosition(button) ?? 0,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(slot.getByRole("radio", { name: B }));
    fireEvent.click(button);
    await slot.findByText("Finish signing in in the tab that opened.");
    expect(
      slot.inspection.rpcCalls
        .filter((call) => call.method === gatewayMethod("connectionsSignIn"))
        .map((call) => call.input),
    ).toEqual([
      { connection: "mcpc_notes", origin: window.location.origin },
      {
        connection: "mcpc_notes",
        origin: window.location.origin,
        authorizationServer: B,
      },
    ]);
    expect(answers).toEqual([]);
  });
});

describe("the organization sign-in card", () => {
  const organizationPayload = {
    ...payload,
    need: "organization",
    reason:
      "The sign-in to your organization (acme.okta.com) ended. Sign in again so agents in this thread can keep using Notes and the other connections that sign in through it.",
    organization: { label: "acme.okta.com", covers: 3 },
  };

  it("signs in to the organization, not the server, and answers once that sign-in comes back", async () => {
    const answers: unknown[] = [];
    const slot = render(
      {
        organizationStatus: () => ({ signedIn: false }),
        organizationSignIn: () => ({
          authorizationUrl: "https://acme.okta.com/authorize?x=1",
          expiresAt: 1,
        }),
      },
      answers,
      { count: 0 },
      organizationPayload,
    );
    slot.getByText("Sign in to your organization (acme.okta.com)", {
      selector: "p",
    });
    slot.getByText(/One sign-in covers 3 connections\./u);
    fireEvent.click(
      slot.getByRole("button", { name: /Sign in with acme\.okta\.com/u }),
    );
    await slot.findByText("Finish signing in in the tab that opened.");
    expect(
      slot.inspection.rpcCalls.some(
        (call) => call.method === gatewayMethod("connectionsSignIn"),
      ),
    ).toBe(false);
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    expect(answers).toEqual([]);
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "@organization",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("leaves the origin out over plain http on another host, opens the paste form, and answers once the pasted address signs in", async () => {
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      origin: "http://10.0.0.11:38886",
    });
    const answers: unknown[] = [];
    const pasted: unknown[] = [];
    const slot = render(
      {
        organizationStatus: () => ({ signedIn: false }),
        organizationSignIn: () => ({
          authorizationUrl: "https://acme.okta.com/authorize?x=1",
          expiresAt: 1,
        }),
        connectionsFinishSignIn: (input) => {
          pasted.push(input);
          return { connection: "@organization" };
        },
      },
      answers,
      { count: 0 },
      organizationPayload,
    );
    fireEvent.click(
      slot.getByRole("button", { name: /Sign in with acme\.okta\.com/u }),
    );
    await slot.findByText(
      "Finish signing in in the tab that opened, then paste the address it ends on below.",
    );
    expect(slot.inspection.rpcCalls).toContainEqual({
      method: gatewayMethod("organizationSignIn"),
      input: {},
    });
    fireEvent.change(
      slot.getByLabelText("Paste the address the browser ended on"),
      { target: { value: "http://127.0.0.1:38886/cb?code=c&state=s" } },
    );
    fireEvent.click(slot.getByRole("button", { name: "Finish" }));
    await waitFor(() =>
      expect(pasted).toEqual([
        { callbackUrl: "http://127.0.0.1:38886/cb?code=c&state=s" },
      ]),
    );
    await slot.emitRealtime(SIGN_IN_CHANGED, {
      connectionId: "@organization",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("answers at once when the organization is already signed in", async () => {
    const answers: unknown[] = [];
    render(
      {
        organizationStatus: () => ({
          configured: true,
          issuer: "https://acme.okta.com",
          label: "acme.okta.com",
          clientId: "bb",
          hasSecret: true,
          signedIn: true,
          renews: true,
          email: null,
          signedInAt: 1,
          endedAt: null,
          redirectUri: "https://you.getbb.app/oauth/callback",
          connections: 1,
        }),
      },
      answers,
      { count: 0 },
      organizationPayload,
    );
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });
});
