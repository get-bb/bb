// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import type { Host, ProjectSource } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import type { SystemEnvironmentProvider } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EnvironmentPickerUI,
  PROVIDER_INPUTS_CONTROL_MISSING_REASON,
} from "./EnvironmentPicker";

const checkoutProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "project-checkout",
  displayName: "Project checkout",
  description: "Work in this project checkout.",
  icon: "Laptop",
  logoUrl: null,
  pluginId: "environment-project-checkout",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: null,
};

const branchProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "branchy",
  displayName: "New branch workspace",
  description: "Prepare a workspace for this thread.",
  icon: "GitBranch",
  logoUrl: null,
  pluginId: "branchy",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: true,
    gitRemote: false,
    projectless: false,
  },
  inputs: null,
};

const sandboxProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "container",
  displayName: "Docker container",
  description: "Prepare a workspace for this thread.",
  icon: "Container",
  logoUrl: null,
  pluginId: "docker-sandbox",
  acceptsEmptyInputs: false,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: {
    type: "object",
    properties: { image: { type: "string" } },
    required: ["image"],
  },
};

const optionalInputsProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "optional-sandbox",
  displayName: "Optional sandbox",
  description: "Prepare a workspace for this thread.",
  icon: "Container",
  logoUrl: null,
  pluginId: "optional-sandbox",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: false,
  },
  inputs: {
    type: "object",
    properties: { image: { type: "string" } },
  },
};

const host = makeHost({
  id: "host_test",
  name: "Local host",
});

const sources: readonly ProjectSource[] = [
  {
    id: "src_test",
    projectId: "proj_test",
    type: "local_path",
    hostId: host.id,
    path: "/tmp/project",
    isDefault: true,
    createdAt: 0,
    updatedAt: 0,
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPicker(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe("EnvironmentPickerUI", () => {
  it("does not expose an ephemeral host through the single-machine fallback", () => {
    const ephemeralHost: Host = {
      ...host,
      name: "Modal sandbox 3f9a",
      type: "ephemeral",
      machineProviderId: "modal-sandbox",
    };
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={ephemeralHost}
        isLocal={false}
        providers={[checkoutProvider]}
        onSelectProvider={vi.fn()}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    expect(screen.queryByText(ephemeralHost.name)).toBeNull();
    expect(
      screen.getByRole("option", { name: "No host connected" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("option", { name: /Project checkout/u }),
    ).toBeNull();
  });

  it("omits providers absent from scoped eligibility and retains eligible rows", () => {
    const setupProvider = {
      ...optionalInputsProvider,
      availability: {
        status: "setup-required" as const,
        message: "Configure credentials",
      },
    };
    render(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[checkoutProvider, branchProvider, setupProvider]}
        onSelectProvider={vi.fn()}
        providersByHostId={
          new Map([[host.id, [checkoutProvider, setupProvider]]])
        }
        modal={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    expect(
      screen.queryByRole("option", { name: /New branch workspace/u }),
    ).toBeNull();
    expect(
      screen
        .getByRole("option", { name: /Optional sandbox/u })
        .getAttribute("aria-disabled"),
    ).toBe("false");
    expect(screen.getByText("Configure credentials")).toBeTruthy();
  });
  it("omits a projectless-only provider from a project picker", () => {
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[
          checkoutProvider,
          {
            ...optionalInputsProvider,
            id: "personal-workspace",
            displayName: "Personal workspace",
            description: "Prepare a workspace for this thread.",
            icon: "Folder",
            requires: {
              projectCheckout: false,
              gitCheckout: false,
              gitRemote: false,
              projectless: true,
            },
          },
        ]}
        selectedProviderHostId={host.id}
        onSelectProvider={vi.fn()}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    expect(
      screen.getByRole("option", { name: /Project checkout/u }),
    ).toBeTruthy();
    expect(screen.queryByText("Personal workspace")).toBeNull();
  });

  it("hides an unavailable provider that is not selected and keeps unknown ones", () => {
    render(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[
          checkoutProvider,
          {
            ...branchProvider,
            availability: {
              status: "unavailable",
              message: "No reflink support",
            },
          },
          { ...optionalInputsProvider, availability: null },
        ]}
        selectedProviderHostId={host.id}
        onSelectProvider={vi.fn()}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });

    expect(
      screen.getByRole("option", { name: /Project checkout/u }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("option", { name: /New branch workspace/u }),
    ).toBeNull();
    expect(screen.queryByText("No reflink support")).toBeNull();
    expect(
      screen.getByRole("option", { name: /Optional sandbox/u }),
    ).toBeTruthy();
  });

  it("selects a setup-required composed provider without navigating away", () => {
    const onSelectProvider = vi.fn();
    const setupRequiredProvider: SystemEnvironmentProvider = {
      ...sandboxProvider,
      machineProviderId: "modal-sandbox",
      acceptsEmptyInputs: true,
      machineAvailability: {},
      inputs: null,
      availability: {
        status: "setup-required",
        message: "Add Modal credentials",
      },
    };
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[setupRequiredProvider]}
        onSelectProvider={onSelectProvider}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });

    const providerItem = screen.getByRole("option", {
      name: /Docker container/u,
    });
    expect(providerItem.getAttribute("href")).toBeNull();
    expect(screen.queryByText("Set it up in plugin settings")).toBeNull();
    expect(providerItem.getAttribute("aria-disabled")).toBe("false");
    expect(screen.getByText("Add Modal credentials")).toBeTruthy();
    fireEvent.click(providerItem);
    expect(onSelectProvider).toHaveBeenCalledWith(setupRequiredProvider, null);
  });

  it("disables a provider that declares inputs until its plugin registers a control", () => {
    const onSelectProvider = vi.fn();
    const { rerender } = render(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[sandboxProvider]}
        onSelectProvider={onSelectProvider}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    const disabledItem = screen.getByRole("option", {
      name: /Docker container/u,
    });
    expect(disabledItem.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByText(PROVIDER_INPUTS_CONTROL_MISSING_REASON),
    ).toBeTruthy();

    rerender(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[sandboxProvider]}
        inputsControlProviderIds={new Set([sandboxProvider.id])}
        onSelectProvider={onSelectProvider}
        modal={false}
      />,
    );
    const enabledItem = screen.getByRole("option", {
      name: /Docker container/u,
    });
    expect(enabledItem.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(enabledItem);
    expect(onSelectProvider).toHaveBeenCalledWith(sandboxProvider, host.id);
  });

  it("keeps a provider whose inputs schema requires nothing selectable without a control", () => {
    const onSelectProvider = vi.fn();
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={sources}
        host={host}
        isLocal
        providers={[optionalInputsProvider]}
        onSelectProvider={onSelectProvider}
        modal={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    const item = screen.getByRole("option", { name: /Optional sandbox/u });
    expect(item.getAttribute("aria-disabled")).toBe("false");
    expect(screen.queryByText(PROVIDER_INPUTS_CONTROL_MISSING_REASON)).toBe(
      null,
    );
    fireEvent.click(item);
    expect(onSelectProvider).toHaveBeenCalledWith(
      optionalInputsProvider,
      host.id,
    );
  });
});

describe("EnvironmentPickerUI multi-machine menu", () => {
  const HOUR_MS = 60 * 60 * 1000;

  const thisMachine: Host = {
    ...host,
    id: "host_local",
    name: "MacBook Pro",
  };
  const studio: Host = {
    ...host,
    id: "host_studio",
    name: "Mac Studio",
  };
  const devVm: Host = {
    ...host,
    id: "host_vm",
    name: "dev-vm",
    status: "disconnected",
    lastSeenAt: Date.now() - 2 * HOUR_MS,
  };
  const manyHosts = [
    thisMachine,
    studio,
    devVm,
    makeHost({ ...host, id: "host_build", name: "Build server" }),
    makeHost({ ...host, id: "host_office", name: "Office Mac Studio" }),
    makeHost({ ...host, id: "host_travel", name: "Travel laptop" }),
  ] as const;

  const machineSources: readonly ProjectSource[] = [
    { ...sources[0]!, id: "src_local", hostId: thisMachine.id, path: "~/bb" },
    { ...sources[0]!, id: "src_studio", hostId: studio.id, path: "~/code/bb" },
  ];

  function renderMachineMenu(overrides?: {
    hosts?: readonly Host[];
    host?: Host;
    value?: string;
    selectedProviderHostId?: string | null;
    providers?: readonly SystemEnvironmentProvider[];
    onSelectProvider?: (
      provider: SystemEnvironmentProvider,
      hostId: string | null,
    ) => void;
    onSelectHost?: (hostId: string) => void;
  }) {
    renderPicker(
      <EnvironmentPickerUI
        value={overrides?.value ?? "provider:project-checkout"}
        sources={machineSources}
        host={overrides?.host ?? thisMachine}
        isLocal
        machines={{
          hosts: overrides?.hosts ?? [thisMachine, studio, devVm],
          localDaemonHostId: thisMachine.id,
          primaryHostId: thisMachine.id,
        }}
        providers={overrides?.providers ?? [checkoutProvider]}
        selectedProviderHostId={
          overrides?.selectedProviderHostId === undefined
            ? thisMachine.id
            : overrides.selectedProviderHostId
        }
        onSelectProvider={overrides?.onSelectProvider ?? vi.fn()}
        onSelectHost={overrides?.onSelectHost}
        modal={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
  }

  it("fuzzy-searches machine names and host ids while keeping hostless targets visible", () => {
    const modalComposition: SystemEnvironmentProvider = {
      ...sandboxProvider,
      id: "modal-composition",
      displayName: "Modal Sandbox",
      machineProviderId: "modal-sandbox",
    };
    renderMachineMenu({
      hosts: manyHosts,
      providers: [checkoutProvider, modalComposition],
    });
    const search = screen.getByRole("combobox", { name: "Search machines" });

    fireEvent.change(search, { target: { value: "OMS" } });
    expect(screen.queryByRole("option", { name: "Mac Studio" })).toBeNull();
    expect(
      screen.getByRole("option", { name: "Office Mac Studio" }),
    ).toBeTruthy();
    expect(screen.getByText("On MacBook Pro")).toBeTruthy();
    expect(
      screen.getByRole("option", { name: /Project checkout/u }),
    ).toBeTruthy();
    expect(screen.queryByText("Other environments")).toBeNull();
    expect(screen.getByRole("option", { name: /Modal Sandbox/u })).toBeTruthy();

    fireEvent.change(search, { target: { value: "host_travel" } });
    expect(screen.getByRole("option", { name: "Travel laptop" })).toBeTruthy();

    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No machines found")).toBeTruthy();
    expect(screen.getByRole("option", { name: /Modal Sandbox/u })).toBeTruthy();
  });

  it("selects a host-scoped provider for the previewed machine", () => {
    const onSelectProvider = vi.fn();
    renderMachineMenu({
      providers: [branchProvider],
      onSelectProvider,
    });

    fireEvent.click(screen.getByRole("option", { name: "Mac Studio" }));
    const providerItem = screen.getByRole("option", {
      name: /New branch workspace/u,
    });
    fireEvent.click(providerItem);
    expect(onSelectProvider).toHaveBeenCalledWith(branchProvider, studio.id);
  });

  it("hides existing ephemeral hosts and keeps their composition entry", () => {
    const ephemeralHost: Host = {
      ...studio,
      id: "host_sandbox",
      name: "Modal sandbox 3f9a",
      type: "ephemeral",
      machineProviderId: "modal-sandbox",
    };
    const modalComposition: SystemEnvironmentProvider = {
      ...sandboxProvider,
      id: "modal-composition",
      displayName: "Modal Sandbox",
      machineProviderId: "modal-sandbox",
    };
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={machineSources}
        host={thisMachine}
        isLocal
        machines={{
          hosts: [thisMachine, studio, ephemeralHost],
          localDaemonHostId: thisMachine.id,
          primaryHostId: thisMachine.id,
        }}
        providers={[checkoutProvider, modalComposition]}
        selectedProviderHostId={thisMachine.id}
        onSelectProvider={vi.fn()}
        modal={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });

    expect(screen.queryByText(ephemeralHost.name)).toBeNull();
    expect(screen.getByRole("option", { name: /Modal Sandbox/u })).toBeTruthy();
    expect(
      screen.getAllByRole("option", { name: /Project checkout/u }),
    ).toHaveLength(2);
  });

  it("hides a provider on the machine that reports it unavailable", () => {
    render(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={machineSources}
        host={thisMachine}
        isLocal
        machines={{
          hosts: [thisMachine, studio],
          localDaemonHostId: thisMachine.id,
          primaryHostId: thisMachine.id,
        }}
        providers={[checkoutProvider]}
        providersByHostId={
          new Map([
            [
              thisMachine.id,
              [
                {
                  ...checkoutProvider,
                  availability: { status: "available" },
                },
              ],
            ],
            [
              studio.id,
              [
                {
                  ...checkoutProvider,
                  availability: {
                    status: "unavailable",
                    message: "Checkout missing on Mac Studio",
                  },
                },
              ],
            ],
          ])
        }
        selectedProviderHostId={thisMachine.id}
        onSelectProvider={vi.fn()}
        modal={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });

    const checkoutItems = screen.getAllByRole("option", {
      name: /Project checkout/u,
    });
    expect(checkoutItems).toHaveLength(1);
    expect(checkoutItems[0]!.getAttribute("aria-disabled")).toBe("false");
    expect(screen.queryByText("Checkout missing on Mac Studio")).toBeNull();
  });

  it("disables an offline machine's options and shows when it was last seen", () => {
    renderMachineMenu();

    fireEvent.click(screen.getByRole("option", { name: "dev-vm" }));
    expect(screen.getByText(/last seen 2h ago/u)).toBeTruthy();
    const checkoutItems = screen.getAllByRole("option", {
      name: /Project checkout/u,
    });
    expect(checkoutItems).toHaveLength(1);
    expect(checkoutItems[0]!.getAttribute("aria-disabled")).toBe("true");
  });

  it.each(["removing", "resuming"] as const)(
    "disables options on a machine that is %s",
    (phase) => {
      const unavailableStudio: Host = {
        ...studio,
        lifecycle: { ...studio.lifecycle, phase },
      };
      renderPicker(
        <EnvironmentPickerUI
          value="provider:project-checkout"
          sources={machineSources}
          host={thisMachine}
          isLocal
          machines={{
            hosts: [thisMachine, unavailableStudio],
            localDaemonHostId: thisMachine.id,
            primaryHostId: thisMachine.id,
          }}
          providers={[checkoutProvider]}
          selectedProviderHostId={thisMachine.id}
          onSelectProvider={vi.fn()}
          modal={false}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
        button: 0,
      });

      const checkoutItems = screen.getAllByRole("option", {
        name: /Project checkout/u,
      });
      expect(checkoutItems[1]!.getAttribute("aria-disabled")).toBe("true");
    },
  );

  it("lists every eligible provider row under each machine", () => {
    const onSelectProvider = vi.fn();
    renderPicker(
      <EnvironmentPickerUI
        value="provider:project-checkout"
        sources={machineSources}
        host={thisMachine}
        isLocal
        machines={{
          hosts: [thisMachine, studio],
          localDaemonHostId: thisMachine.id,
          primaryHostId: thisMachine.id,
        }}
        providers={[branchProvider, sandboxProvider]}
        selectedProviderHostId={null}
        inputsControlProviderIds={new Set([sandboxProvider.id])}
        onSelectProvider={onSelectProvider}
        modal={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });

    const providerItems = screen.getAllByRole("option", {
      name: /New branch workspace/u,
    });
    expect(providerItems).toHaveLength(2);
    fireEvent.click(providerItems[1]!);
    expect(onSelectProvider).toHaveBeenCalledWith(branchProvider, studio.id);

    fireEvent.click(screen.getByRole("button", { name: "Environment" }), {
      button: 0,
    });
    const sandboxItems = screen.getAllByRole("option", {
      name: /Docker container/u,
    });
    expect(sandboxItems).toHaveLength(2);
    fireEvent.click(sandboxItems[0]!);
    expect(onSelectProvider).toHaveBeenCalledWith(
      sandboxProvider,
      thisMachine.id,
    );
  });
});
