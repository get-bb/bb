import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../environments/primary", () => ({
  resolvePrimaryEnvironmentHttpUrl: (pathname: string) =>
    new URL(pathname, "http://server.test").toString(),
}));

const { addableKinds, chosenSandbox, sandboxChoices, startsForAThread } =
  await import("./MachinesModel");
type MachineKind = import("./MachinesModel").MachineKind;

const DIRECT = { provision: "api", lifecycle: "managed", state: "blank", transport: "direct" } as const;
const LINKED = { provision: "api", lifecycle: "managed", state: "blank", transport: "link" } as const;
const OWN = { provision: "enrolled", lifecycle: "external", state: "lived-in", transport: "link" } as const;

const shell: MachineKind = {
  id: "just-bash",
  label: "Built-in shell",
  description: "A shell inside the server.",
  traits: DIRECT,
  addable: false,
};
const sandbox: MachineKind = {
  id: "process",
  label: "Sandbox on this server",
  description: "A directory and a daemon.",
  traits: LINKED,
  addable: true,
};
const kinds = [shell, sandbox];

describe("the kinds an add-machine dialog offers", () => {
  it("are only the ones the server says a workspace can add", () => {
    expect(addableKinds(kinds)).toEqual([sandbox]);
    expect(addableKinds([shell])).toEqual([]);
  });
});

describe("the kinds a thread's own sandbox can be made from", () => {
  it("are the ones the server drives or starts on demand, never a person's computer", () => {
    expect(startsForAThread(DIRECT)).toBe(true);
    expect(startsForAThread(LINKED)).toBe(true);
    expect(startsForAThread(OWN)).toBe(false);
  });
});

describe("the choices of a workspace's sandbox default", () => {
  it("are the deployment's, each other kind a thread can be given, and none", () => {
    expect(sandboxChoices({ kinds, deploymentDefault: "just-bash" })).toEqual([
      { value: "deployment", kind: null, label: "The deployment's default (Built-in shell)" },
      { value: "kind:process", kind: "process", label: "Sandbox on this server" },
      { value: "kind:none", kind: "none", label: "No sandbox" },
    ]);
  });

  it("offer none once, as the deployment's, where the deployment gives no sandbox", () => {
    expect(sandboxChoices({ kinds, deploymentDefault: "none" })).toEqual([
      { value: "deployment", kind: null, label: "The deployment's default (no sandbox)" },
      { value: "kind:just-bash", kind: "just-bash", label: "Built-in shell" },
      { value: "kind:process", kind: "process", label: "Sandbox on this server" },
    ]);
  });

  it("leave out a kind no thread can be given", () => {
    const paired: MachineKind = { ...sandbox, id: "paired", label: "A computer", traits: OWN };
    expect(
      sandboxChoices({ kinds: [shell, paired], deploymentDefault: "just-bash" }).map(
        (choice) => choice.kind,
      ),
    ).toEqual([null, "none"]);
  });
});

describe("the choice that holds", () => {
  const deploymentDefault = "just-bash";

  it("is the deployment's while the workspace's default is the deployment's", () => {
    expect(chosenSandbox({ kinds, default: "just-bash", deploymentDefault }).kind).toBeNull();
    expect(chosenSandbox({ kinds, default: "none", deploymentDefault: "none" }).kind).toBeNull();
  });

  it("is the kind, or none, that the workspace chose", () => {
    expect(chosenSandbox({ kinds, default: "process", deploymentDefault })).toEqual({
      value: "kind:process",
      kind: "process",
      label: "Sandbox on this server",
    });
    expect(chosenSandbox({ kinds, default: "none", deploymentDefault }).label).toBe("No sandbox");
  });

  it("is named by its id when the deployment does not list it", () => {
    expect(chosenSandbox({ kinds, default: "daytona", deploymentDefault })).toEqual({
      value: "kind:daytona",
      kind: "daytona",
      label: "daytona",
    });
  });
});
