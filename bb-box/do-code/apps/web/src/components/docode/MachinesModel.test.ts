import { describe, expect, it } from "vite-plus/test";

const { addableKinds, chosenSandbox, sandboxChoices, startsForAThread } =
  await import("./MachinesModel");
type MachineKind = import("./MachinesModel").MachineKind;

const DIRECT = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "direct",
} as const;
const LINKED = {
  provision: "api",
  lifecycle: "managed",
  state: "blank",
  transport: "link",
} as const;
const OWN = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
  transport: "link",
} as const;

const shell: MachineKind = {
  id: "machines",
  label: "A computer",
  description: "A computer in Machines.",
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
  it("are only the ones the server says can be added", () => {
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

describe("the choices of the sandbox default", () => {
  it("are the deployment's, each other kind a thread can be given, and none", () => {
    expect(sandboxChoices({ kinds, deploymentDefault: "machines" })).toEqual([
      { value: "deployment", kind: null, label: "The deployment's default (A computer)" },
      { value: "kind:process", kind: "process", label: "Sandbox on this server" },
      { value: "kind:none", kind: "none", label: "No sandbox" },
    ]);
  });

  it("offer none once, as the deployment's, where the deployment gives no sandbox", () => {
    expect(sandboxChoices({ kinds, deploymentDefault: "none" })).toEqual([
      { value: "deployment", kind: null, label: "The deployment's default (no sandbox)" },
      { value: "kind:machines", kind: "machines", label: "A computer" },
      { value: "kind:process", kind: "process", label: "Sandbox on this server" },
    ]);
  });

  it("leave out a kind no thread can be given", () => {
    const paired: MachineKind = { ...sandbox, id: "paired", label: "A computer", traits: OWN };
    expect(
      sandboxChoices({ kinds: [shell, paired], deploymentDefault: "machines" }).map(
        (choice) => choice.kind,
      ),
    ).toEqual([null, "none"]);
  });
});

describe("the choice that holds", () => {
  const deploymentDefault = "machines";

  it("is the deployment's while the default is the deployment's", () => {
    expect(chosenSandbox({ kinds, default: "machines", deploymentDefault }).kind).toBeNull();
    expect(chosenSandbox({ kinds, default: "none", deploymentDefault: "none" }).kind).toBeNull();
  });

  it("is the kind, or none, that the owner chose", () => {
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

describe("the computer a thread's card names", async () => {
  const { threadComputerOf, sharedInWords } = await import("./MachinesModel");
  type Machine = import("./MachinesModel").Machine;
  const members = [
    { id: "ada", name: "Ada" },
    { id: "bea", name: "Bea" },
  ];
  const server: Machine = {
    id: "machines:m1",
    name: "server",
    connector: "machines",
    traits: OWN,
    owner: "user:ada",
    ownerId: "ada",
    readOnly: false,
    shared: false,
    createdAt: 1,
  };

  it("names its creator's computer, whose it is and what the thread can do there, where nothing was tracked", () => {
    expect(
      threadComputerOf({ reads: false, tracked: null, current: server, me: "ada", members }),
    ).toEqual({
      name: "server",
      detail: "Your computer. Runs commands and changes files.",
    });
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: { ...server, name: "ada-laptop", readOnly: true },
        me: "bea",
        members,
      }),
    ).toEqual({
      name: "ada-laptop",
      detail: "Ada's computer. Read-only: reads files, runs nothing.",
    });
  });

  it("says there is none only where the backend says so", () => {
    expect(
      threadComputerOf({ reads: false, tracked: null, current: null, me: "ada", members }),
    ).toBe("none");
    // Not answered yet, or refused: nothing is said rather than something false.
    expect(
      threadComputerOf({ reads: false, tracked: null, current: undefined, me: "ada", members }),
    ).toBeNull();
  });

  it("gives a reader the name alone where the thread tracked it, and nothing otherwise", () => {
    expect(
      threadComputerOf({ reads: true, tracked: "server", current: undefined, me: "bea", members }),
    ).toEqual({ name: "server", detail: null });
    expect(
      threadComputerOf({ reads: true, tracked: null, current: undefined, me: "bea", members }),
    ).toBeNull();
  });

  it("says who else may use a computer in a few words", () => {
    expect(sharedInWords({ shared: false, sharedWith: [] })).toBeNull();
    expect(sharedInWords({ shared: true, sharedWith: [] })).toBe("Shared with everyone");
    expect(sharedInWords({ shared: false, sharedWith: [{ id: "bea", name: "Bea" }] })).toBe(
      "Shared with Bea",
    );
    expect(
      sharedInWords({
        shared: false,
        sharedWith: [
          { id: "bea", name: "Bea" },
          { id: "cy", name: "Cy" },
          { id: "di", name: "Di" },
        ],
      }),
    ).toBe("Shared with 3 people");
  });
});
