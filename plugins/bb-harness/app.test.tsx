// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render as renderElement,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import {
  SignInsService,
  type SignInProvider,
  type SignInStepView,
  type SignInsList,
} from "./src/sign-ins/contract.js";

const app = await loadPluginApp(() => import("./app"));

afterEach(() => {
  cleanup();
});

function provider(
  id: string,
  name: string,
  kinds: readonly ("subscription" | "key")[],
  featured = true,
): SignInProvider {
  return {
    id,
    name,
    featured,
    methods: kinds.map((kind) => ({
      kind,
      label: name,
      subscription: kind === "subscription",
    })),
    signIn: null,
    accounts: [],
    multipleAccounts: true,
  };
}

function account(
  id: string,
  label: string,
  isDefault: boolean,
  models = 3,
): SignInProvider["accounts"][number] {
  return {
    id,
    label,
    isDefault,
    kind: "subscription",
    subscription: true,
    at: 1,
    models,
  };
}

function settle(found: SignInProvider): SignInProvider {
  const first = found.accounts.find((one) => one.isDefault);
  found.signIn =
    first === undefined
      ? null
      : {
          kind: first.kind,
          subscription: first.subscription,
          at: first.at,
          models: first.models,
        };
  return found;
}

async function choose(
  slot: ReturnType<typeof render>,
  trigger: string,
  item: string,
): Promise<void> {
  fireEvent.pointerDown(slot.getByRole("button", { name: trigger }), {
    button: 0,
  });
  fireEvent.click(await slot.findByRole("menuitem", { name: item }));
}

function step(overrides: Partial<SignInStepView>): SignInStepView {
  return {
    id: "flow-1",
    rev: 1,
    provider: "anthropic",
    kind: "subscription",
    status: "waiting",
    prompt: null,
    authUrl: null,
    deviceCode: null,
    progress: null,
    notes: [],
    error: null,
    ...overrides,
  };
}

interface Server {
  listed: number;
  providers: SignInProvider[];
  steps: SignInStepView[];
  answered: string[];
  cancelled: string[];
  calls: { method: string; input: unknown }[];
}

function render(server: Server, experiments: string[] = ["bbHarness"]) {
  const list = (): SignInsList => {
    server.listed += 1;
    return {
      holder: "server",
      providers: server.providers,
    };
  };
  const signIn = (id: string, kind: "subscription" | "key"): SignInProvider => {
    const found = server.providers.find((one) => one.id === id)!;
    const index = found.accounts.length;
    found.accounts.push({
      ...account(
        index === 0 ? id : `${id}#${index + 1}`,
        `Account ${index + 1}`,
        index === 0,
      ),
      kind,
      subscription: kind === "subscription",
    });
    return settle(found);
  };
  const accountOf = (input: unknown) => {
    const { provider: id, account: accountId } = input as {
      provider: string;
      account: string;
    };
    const found = server.providers.find((one) => one.id === id)!;
    return { found, kept: found.accounts.find((one) => one.id === accountId)! };
  };
  const appliedDone = new WeakSet<SignInStepView>();
  const next = (): SignInStepView => {
    const current = server.steps.shift()!;
    if (server.steps.length === 0) {
      server.steps.push(current);
    }
    if (current.status === "done" && !appliedDone.has(current)) {
      appliedDone.add(current);
      signIn(current.provider, "subscription");
    }
    return current;
  };
  return renderSlot(
    app.settingsSections[0]!,
    {},
    {
      services: [
        fakeService(SignInsService, {
          list,
          start: (input) => {
            server.calls.push({ method: "start", input });
            return next();
          },
          step: async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return server.steps[0]!.rev === 1 ? server.steps[0]! : next();
          },
          answer: (input: unknown) => {
            server.answered.push((input as { value: string }).value);
            return next();
          },
          cancel: (input: unknown) => {
            server.cancelled.push((input as { id: string }).id);
            return step({ status: "cancelled" });
          },
          setKey: (input: unknown) => {
            const { provider: id, key } = input as {
              provider: string;
              key: string;
            };
            if (key === "refused") {
              throw new Error("That key was not taken.");
            }
            server.answered.push(key);
            return signIn(id, "key");
          },
          signOut: (input: unknown) => {
            server.calls.push({ method: "signOut", input });
            const { provider: id, account: accountId } = input as {
              provider: string;
              account?: string;
            };
            const found = server.providers.find((one) => one.id === id)!;
            found.accounts = found.accounts.filter(
              (one) => accountId !== undefined && one.id !== accountId,
            );
            if (
              found.accounts.length > 0 &&
              !found.accounts.some((one) => one.isDefault)
            ) {
              found.accounts[0]!.isDefault = true;
            }
            return settle(found);
          },
          rename: (input: unknown) => {
            server.calls.push({ method: "rename", input });
            const { found, kept } = accountOf(input);
            kept.label = (input as { label: string }).label;
            return settle(found);
          },
          setDefault: (input: unknown) => {
            server.calls.push({ method: "setDefault", input });
            const { found, kept } = accountOf(input);
            for (const one of found.accounts) {
              one.isDefault = one === kept;
            }
            return settle(found);
          },
        }),
      ],
      experiments,
    },
  );
}

function fresh(): Server {
  return {
    listed: 0,
    providers: [
      provider("anthropic", "Anthropic", ["subscription", "key"]),
      provider("github-copilot", "GitHub Copilot", ["subscription"]),
      provider("openrouter", "OpenRouter", ["key"]),
      provider("groq", "Groq", ["key"], false),
    ],
    steps: [],
    answered: [],
    cancelled: [],
    calls: [],
  };
}

describe("bb harness's settings page", () => {
  it("offers no sign-in and asks the server for nothing while the experiment is off, and says where to turn it on", async () => {
    const server = fresh();
    const slot = render(server, []);
    await slot.findByText(
      /bb harness is an early adopter feature and is turned off\. Turn on bb harness under Settings, Experiments/u,
    );
    expect(slot.queryByText("Anthropic")).toBeNull();
    expect(slot.queryByRole("button")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.listed).toBe(0);
  });

  it("signs in with a pasted code: a link to the provider's page, a field for the code, then the provider is signed in", async () => {
    const server = fresh();
    server.steps = [
      step({
        authUrl: {
          url: "https://provider.example/authorize?state=abc",
          instructions:
            "Finish signing in, then paste the code the page shows here.",
        },
        prompt: {
          id: "prompt-1",
          type: "manual_code",
          message: "Paste the authorization code",
        },
      }),
      step({ rev: 2, progress: "Exchanging the code…" }),
      step({ rev: 3, status: "done" }),
    ];
    const slot = render(server);
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Anthropic" }),
    );
    const link = await slot.findByRole("link", {
      name: /Open the Anthropic sign-in page/u,
    });
    expect(link.getAttribute("href")).toBe(
      "https://provider.example/authorize?state=abc",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    slot.getByText(/paste the code the page shows here/u);
    const field = slot.getByLabelText("Paste the authorization code");
    expect(
      (slot.getByRole("button", { name: "Continue" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.change(field, { target: { value: " the-code#state " } });
    fireEvent.click(slot.getByRole("button", { name: "Continue" }));

    await slot.findByText(
      "Signed in with a subscription, 3 models",
      {},
      { timeout: 5_000 },
    );
    expect(server.answered).toEqual(["the-code#state"]);
    slot.getByRole("button", { name: "Sign out" });
    expect(slot.queryByText(/Not signed in to any model provider/u)).toBeNull();
    expect(slot.container.textContent).not.toContain("the-code");
  });

  it("signs in with a device code: the code and where to enter it, with nothing to paste", async () => {
    const server = fresh();
    server.steps = [
      step({
        provider: "github-copilot",
        deviceCode: {
          userCode: "WXYZ-1234",
          verificationUri: "https://provider.example/device",
        },
      }),
      step({ provider: "github-copilot", rev: 2, status: "done" }),
    ];
    const slot = render(server);
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to GitHub Copilot" }),
    );
    expect((await slot.findByLabelText("Sign-in code")).textContent).toBe(
      "WXYZ-1234",
    );
    expect(
      slot
        .getByRole("link", { name: "https://provider.example/device" })
        .getAttribute("href"),
    ).toBe("https://provider.example/device");
    expect(slot.queryByRole("button", { name: "Continue" })).toBeNull();
    await slot.findByText("Signed in with a subscription, 3 models");
  });

  it("says why a sign-in failed and starts again, and cancels the sign-in when it is closed", async () => {
    const server = fresh();
    server.steps = [
      step({
        status: "failed",
        error: "The provider did not take that code.",
      }),
      step({
        id: "flow-2",
        prompt: { id: "prompt-2", type: "text", message: "Paste the code" },
      }),
    ];
    const slot = render(server);
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Anthropic" }),
    );
    expect((await slot.findByRole("alert")).textContent).toBe(
      "The provider did not take that code.",
    );
    fireEvent.click(slot.getByRole("button", { name: "Try again" }));
    await slot.findByLabelText("Paste the code");
    fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(server.cancelled).toEqual(["flow-2"]));
    slot.getByRole("button", { name: "Sign in to Anthropic" });
  });

  it("takes an API key in a hidden field and does not show it again, and says when it was refused", async () => {
    const server = fresh();
    const slot = render(server);
    fireEvent.click(
      await slot.findByRole("button", {
        name: "Use an API key for OpenRouter",
      }),
    );
    const field = slot.getByLabelText("OpenRouter API key") as HTMLInputElement;
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: "refused" } });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await slot.findByText("That key was not taken.");

    fireEvent.change(field, { target: { value: "sk-the-key" } });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await slot.findByText("Signed in with an API key, 3 models");
    expect(server.answered).toEqual(["sk-the-key"]);
    expect(slot.container.innerHTML).not.toContain("sk-the-key");
  });

  it("signs out only after a second press that says what it does", async () => {
    const server = fresh();
    server.providers[0]!.accounts = [
      account("anthropic", "Account 1", true, 12),
    ];
    settle(server.providers[0]!);
    const slot = render(server);
    await slot.findByText("Signed in with a subscription, 12 models");
    fireEvent.click(slot.getByRole("button", { name: "Sign out" }));
    slot.getByText(/Threads that use its models will say so/u);
    fireEvent.click(slot.getByRole("button", { name: "Keep" }));
    slot.getByText("Signed in with a subscription, 12 models");

    fireEvent.click(slot.getByRole("button", { name: "Sign out" }));
    fireEvent.click(
      slot.getByRole("button", { name: "Sign out of Anthropic" }),
    );
    await slot.findByRole("button", { name: "Sign in to Anthropic" });
    await slot.findByText(/Not signed in to any model provider yet/u);
    expect(
      server.calls
        .filter((call) => call.method === "signOut")
        .map((call) => call.input),
    ).toEqual([{ provider: "anthropic" }]);
  });
  it("adds another account from the end of the list, names it, makes it the default, and signs out of one account only", async () => {
    const server = fresh();
    server.providers[0]!.accounts = [account("anthropic", "Account 1", true)];
    settle(server.providers[0]!);
    server.steps = [step({ rev: 1, status: "done" })];
    const slot = render(server);

    await slot.findByText("Signed in with a subscription, 3 models");
    expect(
      slot.queryByRole("button", { name: "Actions for Account 1" }),
    ).toBeNull();
    fireEvent.pointerDown(
      slot.getByRole("button", { name: "Add another account" }),
      { button: 0 },
    );
    fireEvent.click(await slot.findByRole("menuitem", { name: "Anthropic" }));
    slot.getByText("New Anthropic account");
    fireEvent.click(
      slot.getByRole("button", {
        name: "Sign in to another Anthropic account",
      }),
    );
    await slot.findByRole("button", { name: "Actions for Account 2" });
    slot.getByRole("button", { name: "Actions for Account 1" });
    slot.getByText("Default");

    await choose(slot, "Actions for Account 2", "Rename");
    const field = slot.getByLabelText("Name of Account 2");
    fireEvent.change(field, { target: { value: " Work " } });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await slot.findByRole("button", { name: "Actions for Work" });

    await choose(slot, "Actions for Work", "Make default");
    await waitFor(() =>
      expect(server.providers[0]!.accounts[1]!.isDefault).toBe(true),
    );

    await choose(slot, "Actions for Account 1", "Sign out");
    slot.getByText("Threads that use this account switch to Work.");
    fireEvent.click(
      slot.getByRole("button", { name: "Sign out of Account 1" }),
    );
    await waitFor(() =>
      expect(
        slot.queryByRole("button", { name: "Actions for Work" }),
      ).toBeNull(),
    );
    slot.getByText("Anthropic");
    slot.getByRole("button", { name: "Sign out" });
    const asked = new Set(["start", "rename", "setDefault", "signOut"]);
    expect(
      server.calls
        .filter((call) => asked.has(call.method))
        .map((call) => [call.method, call.input]),
    ).toEqual([
      ["start", { provider: "anthropic", kind: "subscription", add: true }],
      [
        "rename",
        { provider: "anthropic", account: "anthropic#2", label: "Work" },
      ],
      ["setDefault", { provider: "anthropic", account: "anthropic#2" }],
      ["signOut", { provider: "anthropic", account: "anthropic" }],
    ]);
  });

  it("says an account's sign-in ran out and signs in to that account again", async () => {
    const server = fresh();
    server.providers[0]!.accounts = [
      account("anthropic", "Personal", true),
      { ...account("anthropic#2", "Work", false), ranOut: true },
    ];
    settle(server.providers[0]!);
    server.steps = [
      step({
        prompt: { id: "prompt-1", type: "text", message: "Paste the code" },
      }),
    ];
    const slot = render(server);

    await slot.findByText(
      "The sign-in has run out. Sign in again to use this account.",
    );
    fireEvent.click(
      slot.getByRole("button", { name: "Sign in to Work again" }),
    );
    await slot.findByLabelText("Paste the code");
    expect(
      server.calls
        .filter((call) => call.method === "start")
        .map((call) => call.input),
    ).toEqual([
      { provider: "anthropic", kind: "subscription", account: "anthropic#2" },
    ]);
  });

  it("keeps a provider's only account on one row, and says when its sign-in ran out", async () => {
    const server = fresh();
    server.providers[0]!.accounts = [
      { ...account("anthropic", "Account 1", true), ranOut: true },
    ];
    settle(server.providers[0]!);
    const slot = render(server);

    await slot.findByText(
      "The sign-in has run out. Sign in again to use its models.",
    );
    slot.getByRole("button", { name: "Sign in to Anthropic again" });
    slot.getByRole("button", { name: "Sign out" });
    expect(slot.queryByText("Account 1")).toBeNull();
  });

  it("offers no second account of a provider that takes one only", async () => {
    const server = fresh();
    server.providers[0]!.accounts = [account("anthropic", "Account 1", true)];
    server.providers[0]!.multipleAccounts = false;
    settle(server.providers[0]!);
    const slot = render(server);
    await slot.findByRole("button", { name: "Sign out" });
    expect(
      slot.queryByRole("button", { name: "Add another account" }),
    ).toBeNull();
  });
});

it("shows the model's maker, or the bb icon alone when it doesn't know it", () => {
  const registered = app.providerIcons.find(
    ({ providerId }) => providerId === "bb-harness",
  );
  if (registered === undefined) throw new Error("No icon for bb harness");
  const { icon: ProviderMark, modelLabel } = registered;
  const makerFor = (model?: string) => {
    const view = renderElement(<ProviderMark model={model} />);
    const maker = view.container
      .querySelector("[data-model-maker]")
      ?.getAttribute("data-model-maker");
    view.unmount();
    return maker;
  };
  const claude = "openrouter/anthropic/claude-sonnet-4.5";
  expect(makerFor(claude)).toBe("claude");
  expect(modelLabel?.(claude)).toBe("Claude");
  expect(makerFor("openai/some-new-model")).toBeUndefined();
  expect(modelLabel?.("openai/some-new-model")).toBeNull();
  expect(makerFor()).toBeUndefined();
});
