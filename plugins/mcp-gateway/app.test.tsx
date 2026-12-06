// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { addressLabel, nameFromAddress } from "./src/settings-text.js";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

const linear = {
  id: "mcpc_linear",
  slug: "linear",
  name: "Linear",
  url: "https://mcp.linear.app/mcp",
  era: "auto" as const,
  enabled: true,
  headerNames: ["Authorization"],
  createdAt: 1,
  updatedAt: 1,
  signIn: null,
};
const figma = {
  ...linear,
  id: "mcpc_figma",
  slug: "figma",
  name: "Figma",
  url: "http://127.0.0.1:3845/mcp",
  enabled: false,
  headerNames: [],
};
const reached = {
  ok: true as const,
  era: "modern" as const,
  protocolVersion: "2026-07-28",
  serverName: "linear-mcp",
  serverVersion: "1.4.0",
  toolCount: 2,
};

function section() {
  const found = app.settingsSections.find(
    (candidate) => candidate.id === "connections",
  );
  if (found === undefined) throw new Error("no connections section");
  return found;
}

describe("the names bb suggests", () => {
  it("reads a name and a short address out of a server address", () => {
    expect(nameFromAddress("https://mcp.linear.app/mcp")).toBe("Linear");
    expect(nameFromAddress("https://api.githubcopilot.com/mcp/")).toBe(
      "Githubcopilot",
    );
    expect(nameFromAddress("http://127.0.0.1:3845/mcp")).toBe("127.0.0.1:3845");
    expect(nameFromAddress("not a url")).toBe("");
    expect(addressLabel("https://mcp.linear.app/mcp")).toBe(
      "mcp.linear.app/mcp",
    );
    expect(addressLabel("https://example.com/")).toBe("example.com");
  });
});

describe("Settings: connections", () => {
  it("says so when there are none", async () => {
    const slot = renderSlot(
      section(),
      {},
      { rpc: { "connections.list": () => ({ connections: [] }) } },
    );
    await slot.findByText(/No connections yet/u);
  });

  it("lists connections with whether each can be reached", async () => {
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [linear, figma] }),
          "connections.test": () => ({
            ok: false,
            reason: "unreachable",
            error: "fetch failed",
          }),
        },
      },
    );
    await slot.findByText("Linear");
    slot.getByText("mcp.linear.app/mcp");
    slot.getByText("127.0.0.1:3845/mcp");
    await slot.findByText("Can't reach");
    slot.getByText("Off");
  });

  it("adds a server with a sealed header and opens its page", async () => {
    const added: unknown[] = [];
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [] }),
          "connections.add": (input) => {
            added.push(input);
            return { connection: linear, probe: reached };
          },
          "tools.list": () => ({
            tools: [
              {
                name: "linear__create_issue",
                connection: "linear",
                title: null,
                description: "Create an issue in a team.",
                inputSchema: {},
              },
            ],
            failed: [],
          }),
        },
      },
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Add connection" }),
    );
    fireEvent.change(slot.getByLabelText("Server address"), {
      target: { value: "https://mcp.linear.app/mcp" },
    });
    expect(slot.getByLabelText("Name").getAttribute("placeholder")).toBe(
      "Linear",
    );
    fireEvent.click(slot.getByText("Use an API key or header"));
    fireEvent.change(await slot.findByLabelText("Value"), {
      target: { value: "Bearer s3cret" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add connection" }));

    await slot.findByText("linear-mcp 1.4.0 · protocol 2026-07-28 · 2 tools");
    expect(added).toEqual([
      {
        url: "https://mcp.linear.app/mcp",
        name: "Linear",
        headers: { Authorization: "Bearer s3cret" },
      },
    ]);
    expect(slot.container.textContent).not.toContain("s3cret");
    slot.getByText("Authorization");

    fireEvent.mouseDown(slot.getByRole("tab", { name: "Tools" }));
    fireEvent.click(slot.getByRole("tab", { name: "Tools" }));
    await slot.findByText("linear__create_issue");
  });

  it("shows why a server could not be added", async () => {
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [] }),
          "connections.add": () => {
            throw new Error('a connection named "linear" already exists');
          },
        },
      },
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Add connection" }),
    );
    fireEvent.change(slot.getByLabelText("Server address"), {
      target: { value: "https://mcp.linear.app/mcp" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Add connection" }));
    expect((await slot.findByRole("alert")).textContent).toContain(
      "already exists",
    );
  });

  it("turns a connection off and removes it after asking", async () => {
    const calls: [string, unknown][] = [];
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [linear] }),
          "connections.test": () => reached,
          "tools.list": () => ({ tools: [], failed: [] }),
          "connections.update": (input) => {
            calls.push(["update", input]);
            return { connection: { ...linear, enabled: false } };
          },
          "connections.remove": (input) => {
            calls.push(["remove", input]);
            return { removed: linear.id };
          },
        },
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open Linear" }));
    await slot.findByText("Every agent in bb can use it.");
    fireEvent.click(slot.getByRole("switch", { name: "Linear on for agents" }));
    await slot.findByText("No agent can use it.");

    fireEvent.click(slot.getByRole("button", { name: "Remove" }));
    await slot.findByText("Remove Linear?");
    const confirm = slot.getAllByRole("button", { name: "Remove" }).at(-1);
    if (confirm === undefined) throw new Error("no confirm button");
    fireEvent.click(confirm);
    await slot.findByText(/No connections yet/u);
    await waitFor(() =>
      expect(calls).toEqual([
        ["update", { connection: "mcpc_linear", update: { enabled: false } }],
        ["remove", { connection: "mcpc_linear" }],
      ]),
    );
  });
});

const notes = {
  ...linear,
  id: "mcpc_notes",
  slug: "notes",
  name: "Notes",
  url: "https://notes.example/mcp",
  headerNames: [],
};
const signedIn = {
  issuer: "https://auth.notes.example",
  scope: "notes.read",
  expiresAt: 2_000_000_000_000,
  renews: true,
  signedInAt: 1_900_000_000_000,
  needsMoreAccess: false,
};
const needsSignIn = {
  ok: false as const,
  reason: "needs_sign_in" as const,
  error: "Notes needs you to sign in: Settings → MCP connections",
};
const AUTHORIZE =
  "https://auth.notes.example/authorize?state=abc&code_challenge=xyz";

describe("Settings: signing in", () => {
  function signInWorld(
    extra: Record<string, (input: unknown) => unknown> = {},
    initial: { signedIn: boolean; signIn: typeof signedIn } = {
      signedIn: false,
      signIn: signedIn,
    },
  ) {
    const state = { ...initial };
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({
            connections: [
              { ...notes, signIn: state.signedIn ? state.signIn : null },
            ],
          }),
          "connections.test": () => (state.signedIn ? reached : needsSignIn),
          "tools.list": () => ({ tools: [], failed: [] }),
          "connections.signIn": () => ({
            status: "open",
            authorizationUrl: AUTHORIZE,
            expiresAt: 2_000_000_000_000,
          }),
          ...extra,
        },
        openUrl: () => true,
      },
    );
    return { slot, state };
  }

  it("tells needs sign-in apart from can't reach in the list", async () => {
    const { slot } = signInWorld();
    await slot.findByText("Needs sign-in");
    expect(slot.queryByText("Can't reach")).toBeNull();
  });

  it("stops showing a sign-in the server no longer accepts", async () => {
    const { slot, state } = signInWorld(
      {},
      { signedIn: true, signIn: signedIn },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    await slot.findByText("Signed in · renews by itself");

    state.signedIn = false;
    fireEvent.click(slot.getByRole("button", { name: "Test" }));
    await slot.findByText("Needs sign-in");
    await slot.findByRole("button", { name: "Sign in to Notes" });
    expect(slot.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("opens the sign-in page, waits, and shows the result", async () => {
    const { slot, state } = signInWorld({
      "connections.signOut": () => {
        state.signedIn = false;
        return { connection: notes.id, wasSignedIn: true, revoked: true };
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    await slot.findByText("Needs sign-in");
    slot.getByText("The server asks you to sign in.");
    slot.getByText("bb signs in and keeps the token. Agents never see it.");

    fireEvent.click(slot.getByRole("button", { name: "Sign in to Notes" }));
    await slot.findByText("Finish signing in in the tab that opened.");
    expect(slot.navigateCalls).toEqual([{ method: "openUrl", url: AUTHORIZE }]);
    expect(
      slot.rpcCalls.find((call) => call.method === "connections.signIn")?.input,
    ).toEqual({ connection: "mcpc_notes", origin: window.location.origin });
    expect(
      slot.getByText("Open the sign-in page again").getAttribute("href"),
    ).toBe(AUTHORIZE);

    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_other",
      outcome: "signed_in",
      message: null,
    });
    slot.getByText("Finish signing in in the tab that opened.");

    state.signedIn = true;
    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_notes",
      outcome: "signed_in",
      message: null,
    });
    await slot.findByText("Signed in · renews by itself");
    await slot.findByText("Connected");
    expect(slot.queryByRole("button", { name: "Sign in to Notes" })).toBeNull();

    fireEvent.click(slot.getByRole("button", { name: "Sign out" }));
    await slot.findByText("Needs sign-in");
    await slot.findByRole("button", { name: "Sign in to Notes" });
    expect(
      slot.rpcCalls.find((call) => call.method === "connections.signOut")
        ?.input,
    ).toEqual({ connection: "mcpc_notes" });
  });

  it("shows why a sign-in did not finish", async () => {
    const { slot } = signInWorld();
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Notes" }),
    );
    await slot.findByText("Finish signing in in the tab that opened.");
    await slot.emitRealtime("sign-in", {
      connectionId: "mcpc_notes",
      outcome: "failed",
      message: "The sign-in to Notes was not completed (access_denied).",
    });
    expect((await slot.findByRole("alert")).textContent).toContain(
      "was not completed",
    );
    await slot.findByRole("button", { name: "Sign in to Notes" });
  });

  it("asks for an OAuth app when the service will not register bb, and keeps its secret out of the page", async () => {
    const asked: unknown[] = [];
    const { slot } = signInWorld({
      "connections.signIn": (input) => {
        asked.push(input);
        return asked.length === 1
          ? {
              status: "needs_client",
              message:
                "auth.notes.example does not let bb register itself. Create an OAuth app there.",
              redirectUri: "http://localhost/callback",
            }
          : {
              status: "open",
              authorizationUrl: AUTHORIZE,
              expiresAt: 2_000_000_000_000,
            };
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Notes" }),
    );
    await slot.findByText(/does not let bb register itself/u);
    fireEvent.change(slot.getByLabelText("Client ID"), {
      target: { value: "my-app" },
    });
    fireEvent.change(slot.getByLabelText("Client secret, if it has one"), {
      target: { value: "s3cret-value" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Sign in to Notes" }));
    await slot.findByText("Finish signing in in the tab that opened.");
    expect(asked[1]).toEqual({
      connection: "mcpc_notes",
      origin: window.location.origin,
      clientId: "my-app",
      clientSecret: "s3cret-value",
    });
    expect(slot.container.innerHTML).not.toContain("s3cret-value");
  });

  it("finishes from a pasted address when the tab did not come back", async () => {
    const pasted: unknown[] = [];
    const { slot } = signInWorld({
      "connections.finishSignIn": (input) => {
        pasted.push(input);
        return { connection: notes.id };
      },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Notes" }),
    );
    fireEvent.click(await slot.findByText("It did not come back to bb"));
    fireEvent.change(
      slot.getByLabelText("Paste the address the browser ended on"),
      { target: { value: "http://127.0.0.1:4000/cb?code=c&state=s" } },
    );
    fireEvent.click(slot.getByRole("button", { name: "Finish" }));
    await waitFor(() =>
      expect(pasted).toEqual([
        { callbackUrl: "http://127.0.0.1:4000/cb?code=c&state=s" },
      ]),
    );
  });

  it("offers to sign in again when a tool needs more access", async () => {
    const { slot } = signInWorld(
      {},
      { signedIn: true, signIn: { ...signedIn, needsMoreAccess: true } },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open Notes" }));
    await slot.findByText("Signed in · a tool needs more access");
    slot.getByRole("button", { name: "Sign in again" });
    slot.getByRole("button", { name: "Sign out" });
  });

  it("shows no sign-in row for a server that never asked for one", async () => {
    const slot = renderSlot(
      section(),
      {},
      {
        rpc: {
          "connections.list": () => ({ connections: [linear] }),
          "connections.test": () => reached,
          "tools.list": () => ({ tools: [], failed: [] }),
        },
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: "Open Linear" }));
    await slot.findByText("Every agent in bb can use it.");
    expect(slot.queryByText("Sign-in")).toBeNull();
  });
});

it("imports only checked definitions from the selected machine and shows missing keys on the connection", async () => {
  const calls: unknown[] = [];
  const names = ["Authorization", "X-Region"];
  let pending = names;
  const imported = {
    ...linear,
    importedFrom: {
      hostId: "remote",
      agent: "Codex",
      path: "/fixture",
      name: "Linear",
    },
    headerNames: [],
    enabled: false,
  };
  const slot = renderSlot(
    section(),
    {},
    {
      rpc: {
        "connections.list": () => ({ connections: [] }),
        "imports.machines": () => ({
          machines: [
            { id: "server", name: "Server", status: "connected" },
            { id: "remote", name: "Laptop", status: "connected" },
          ],
          defaultId: "server",
        }),
        "imports.scan": (input) => {
          const remote =
            typeof input === "object" &&
            input !== null &&
            "hostId" in input &&
            input.hostId === "remote";
          return {
            found: remote
              ? [
                  {
                    name: "Linear",
                    key: "copy",
                    importable: true,
                    url: linear.url,
                    agent: "Codex",
                    needsValues: names,
                  },
                  {
                    name: "Other",
                    key: "omit",
                    importable: true,
                    url: "https://other.test/",
                    agent: "Gemini CLI",
                    needsValues: [],
                  },
                  {
                    name: "Local",
                    key: "local",
                    importable: false,
                    command: "node",
                    transport: "stdio",
                    agent: "OpenCode",
                    needsValues: [],
                  },
                  {
                    name: "Known",
                    key: "known",
                    importable: false,
                    existing: "known",
                    url: linear.url,
                    agent: "Claude Code",
                    needsValues: [],
                  },
                ]
              : [],
            unreadable: [],
          };
        },
        "imports.apply": (input) => {
          calls.push(input);
          return {
            added: [{ connection: imported, needsValues: names }],
            skipped: [],
          };
        },
        "imports.needsValues": () => pending,
        "connections.setHeaderValues": (input) => {
          calls.push(input);
          pending = [];
          return { connection: { ...imported, headerNames: names } };
        },
      },
    },
  );
  fireEvent.click(await slot.findByRole("button", { name: "Add connection" }));
  const tab = slot.getByRole("tab", { name: "Import" });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  await slot.findByText("No server definitions found.");
  fireEvent.change(slot.getByLabelText("Found on"), {
    target: { value: "remote" },
  });
  await slot.findByText("Key to re-enter");
  slot.getByText("Already connected");
  slot.getByText("Later version");
  expect(
    slot.getByRole("checkbox", { name: "Local" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(slot.getByRole("checkbox", { name: "Other" }));
  fireEvent.click(slot.getByRole("button", { name: "Import 1" }));
  fireEvent.click(await slot.findByRole("button", { name: "Open Linear" }));
  expect(calls).toEqual([
    { hostId: "remote", projectPath: null, keys: ["copy"] },
  ]);
  await slot.findByText("Needs a key");
  slot.getByText(/Re-enter Authorization/u);
  fireEvent.click(slot.getByRole("button", { name: "Enter values" }));
  fireEvent.change(slot.getByLabelText("Authorization"), {
    target: { value: "Bearer fixture-new" },
  });
  fireEvent.change(slot.getByLabelText("X-Region"), {
    target: { value: "local" },
  });
  expect(slot.getByLabelText("X-Region").getAttribute("type")).toBe("password");
  fireEvent.click(slot.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(slot.queryByText("Needs a key")).toBeNull());
  expect(calls.at(-1)).toEqual({
    connection: imported.id,
    values: { Authorization: "Bearer fixture-new", "X-Region": "local" },
  });
  expect(slot.container.textContent).not.toContain("fixture-new");
});

function interactionSlot(
  id: string,
  payload: unknown,
  handlers: {
    submit?: (value: unknown) => Promise<void>;
    cancel?: () => Promise<void>;
  } = {},
) {
  const registration = app.pendingInteractions.find(
    (candidate) => candidate.id === id,
  );
  if (registration === undefined) throw new Error(`no ${id} renderer`);
  return renderSlot(registration, {
    interaction: {
      id: "pint_test",
      threadId: "thr_test",
      title: "card",
      payload: payload as never,
      createdAt: 0,
      expiresAt: null,
    },
    submit: handlers.submit ?? (async () => undefined),
    cancel: handlers.cancel ?? (async () => undefined),
  });
}

const DIGEST = "a".repeat(64);
const addCard = {
  proposalId: "mprop_1",
  digest: DIGEST,
  title: "Add Stripe?",
  rows: [
    {
      label: "Address",
      value: "https://mcp.stripe.com",
      mono: true,
      detail: null,
    },
    {
      label: "For",
      value: "This project (bb)",
      mono: false,
      detail: "Every thread in this project can use it.",
    },
    {
      label: "Sign-in",
      value: "An API key, which you enter next",
      mono: false,
      detail: "Sent as the Authorization header.",
    },
  ],
  warnings: [],
  requestedBy: "The agent in this thread asks.",
  reason: "To look up failed payments.",
  approveLabel: "Add",
  destructive: false,
};

describe("the card that asks to approve a change", () => {
  it("shows exactly what will happen and approves with the proposal's digest", async () => {
    const submit = vi.fn(async (_value: unknown) => undefined);
    const slot = interactionSlot("approval", addCard, { submit });
    slot.getByText("Add Stripe?");
    slot.getByText("https://mcp.stripe.com");
    slot.getByText("This project (bb)");
    slot.getByText("An API key, which you enter next");
    slot.getByText("To look up failed payments.");
    fireEvent.click(slot.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toEqual({
      decision: "approve",
      proposalId: "mprop_1",
      digest: DIGEST,
    });
  });

  it("declines, and shows a warning about a credential in the address", async () => {
    const submit = vi.fn(async (_value: unknown) => undefined);
    const slot = interactionSlot(
      "approval",
      {
        ...addCard,
        title: "Remove Stripe?",
        approveLabel: "Remove",
        destructive: true,
        warnings: ['The address has "api_key=sk_t…" in it.'],
      },
      { submit },
    );
    slot.getByText('The address has "api_key=sk_t…" in it.');
    slot.getByRole("button", { name: "Remove" });
    fireEvent.click(slot.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toEqual({
      decision: "decline",
      proposalId: "mprop_1",
    });
  });

  it("closes a request it cannot read", () => {
    const cancel = vi.fn(async () => undefined);
    const slot = interactionSlot("approval", { title: 1 }, { cancel });
    slot.getByText("This request could not be displayed.");
    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe("the card for a key", () => {
  const keyCard = {
    proposalId: "mprop_1",
    digest: DIGEST,
    title: "Stripe API key",
    description: "It goes to mcp.stripe.com only; the agent never sees it.",
    fields: [
      {
        name: "Authorization",
        description: null,
        placeholder: "Paste the key; bb sends it as Bearer",
      },
    ],
    saveLabel: "Save",
  };

  it("masks the value, checks it, and submits it bound to the proposal", async () => {
    const submit = vi.fn(async (_value: unknown) => undefined);
    const slot = interactionSlot("secret", keyCard, { submit });
    slot.getByText("Stripe API key");
    slot.getByText("It goes to mcp.stripe.com only; the agent never sees it.");
    const input = slot.getByLabelText("Authorization");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(slot.getByRole("button", { name: "Show Authorization" }));
    expect(input.getAttribute("type")).toBe("text");
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await slot.findByText("Authorization: enter a value");
    expect(submit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "rk_live_123" } });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[0]).toEqual({
      proposalId: "mprop_1",
      digest: DIGEST,
      values: { Authorization: "rk_live_123" },
    });
  });

  it("cancels without sending anything", () => {
    const submit = vi.fn(async (_value: unknown) => undefined);
    const cancel = vi.fn(async () => undefined);
    const slot = interactionSlot("secret", keyCard, { submit, cancel });
    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });
});
