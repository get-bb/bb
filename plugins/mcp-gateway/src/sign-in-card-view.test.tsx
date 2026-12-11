// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("../app"));

afterEach(cleanup);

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
      rpc: {
        "connections.list": () => ({ connections: [], projects: [] }),
        ...rpc,
      },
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
        "connections.signIn": () => ({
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
        method: "connections.signIn",
        input: expect.objectContaining({ connection: "mcpc_notes" }),
      }),
    );
    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_other",
      outcome: "signed_in",
      message: null,
    });
    expect(answers).toEqual([]);
    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("shows a failed sign-in, and Not now dismisses the card", async () => {
    const cancelled = { count: 0 };
    const slot = render({}, [], cancelled);
    await slot.emitRealtime("sign-in", {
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
        "connections.list": () => ({
          connections: [
            {
              id: "mcpc_notes",
              signIn: { needsMoreAccess: false },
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
      "connections.signIn": () => ({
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

  it("says so when the request is malformed", () => {
    const slot = render({}, [], { count: 0 }, { nope: true });
    slot.getByText("This sign-in request is invalid.");
  });

  it("lets the person, not the agent, choose the authorization server", async () => {
    const answers: unknown[] = [];
    const B = "https://login.example/tenants/notes";
    const slot = render(
      {
        "connections.signIn": (input) =>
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
        .filter((call) => call.method === "connections.signIn")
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
        "organization.status": () => ({ signedIn: false }),
        "organization.signIn": () => ({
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
        (call) => call.method === "connections.signIn",
      ),
    ).toBe(false);
    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    expect(answers).toEqual([]);
    await slot.emitRealtime("sign-in", {
      connectionId: "@organization",
      outcome: "signed_in",
      message: null,
    });
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });

  it("answers at once when the organization is already signed in", async () => {
    const answers: unknown[] = [];
    render(
      { "organization.status": () => ({ signedIn: true }) },
      answers,
      { count: 0 },
      organizationPayload,
    );
    await waitFor(() => expect(answers).toEqual([{ signedIn: true }]));
  });
});
