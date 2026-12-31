// @vitest-environment jsdom

import { useState } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Icon } from "@bb/shared-ui/icon";
import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import {
  removePluginSlotRegistrations,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { pluginSdkAppImplementation } from "@/lib/plugin-sdk-app-impl";
import { ProviderThreadHeader } from "./ProviderIcon";
import { EnvironmentProviderIcon } from "./EnvironmentProviderIcon";

const ProviderIcon = pluginSdkAppImplementation.experimental_ProviderIcon;

function register(setup: (app: PluginAppBuilder) => void) {
  act(() =>
    setPluginSlotRegistrations(
      "acme",
      collectPluginAppRegistrations({ __bbPluginApp: true, setup }),
    ),
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

it("resolves slot, asset, registered glyph and fallback in order", () => {
  const view = render(
    <ProviderIcon
      providerKind="agent"
      provider={{
        id: "acme",
        logoUrl: "/mark.svg",
        icon: { glyph: "acme/mark" },
      }}
      fallback="Check"
      className="size-4"
      aria-label="Acme"
    />,
  );
  expect(view.getByRole("img", { name: "Acme" }).className).toContain("size-4");
  expect(
    view.container.querySelector('[data-provider-logo="/mark.svg"]'),
  ).not.toBeNull();
  register((app) => {
    app.experimental_icons.register({
      name: "acme/mark",
      component: () => <svg data-mark="glyph" />,
    });
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: () => <Icon name="acme/mark" />,
    });
  });
  expect(view.container.querySelector('[data-mark="glyph"]')).not.toBeNull();
  expect(view.container.querySelector("[data-provider-logo]")).toBeNull();
  register((app) => {
    app.experimental_icons.register({
      name: "acme/mark",
      component: () => <svg data-mark="glyph" />,
    });
  });
  expect(view.container.querySelector("[data-provider-logo]")).not.toBeNull();
  view.rerender(
    <ProviderIcon
      providerKind="agent"
      provider={{ id: "acme", icon: { glyph: "acme/mark" } }}
      fallback="Check"
    />,
  );
  expect(view.container.querySelector('[data-mark="glyph"]')).not.toBeNull();
  act(() => removePluginSlotRegistrations("acme"));
  expect(view.container.querySelector('[data-icon="Check"]')).not.toBeNull();
});

it("renders the caller's fallback glyph when the provider declares none", () => {
  const view = render(
    <ProviderIcon
      providerKind="environment"
      provider={{ id: "personal" }}
      fallback="Folder"
    />,
  );
  expect(view.container.querySelector('[data-icon="Folder"]')).not.toBeNull();
  expect(view.container.querySelector('[data-icon="Code"]')).toBeNull();
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "environment",
      providerId: "personal",
      icon: () => <svg data-override="personal" />,
    }),
  );
  expect(
    view.container.querySelector('[data-override="personal"]'),
  ).not.toBeNull();
  expect(view.container.querySelector('[data-icon="Folder"]')).toBeNull();
  act(() => resetPluginSlotStoreForTest());
  expect(view.container.querySelector('[data-icon="Folder"]')).not.toBeNull();
  expect(view.container.querySelector("[data-override]")).toBeNull();
});

it("keeps a plugin's icon from growing its box, which WebKit makes 300px wide for an SVG without a width", () => {
  const icon = (
    <ProviderIcon
      providerKind="agent"
      provider={{ id: "acme" }}
      aria-label="Acme"
    />
  );
  const view = render(icon);
  const box = () => view.getByRole("img", { name: "Acme" });
  expect(box().classList.contains("min-w-max")).toBe(true);
  register((app) => {
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: ({ className }) => (
        <svg className={className} viewBox="0 0 24 24" />
      ),
    });
  });
  expect(box().querySelector("svg.size-full")).not.toBeNull();
  expect(box().classList.contains("min-w-max")).toBe(false);
});

it("resolves environment provider overrides through EnvironmentProviderIcon", () => {
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "environment",
      providerId: "git-worktree",
      icon: () => <svg data-override="git-worktree" />,
    }),
  );
  const view = render(
    <EnvironmentProviderIcon
      provider={{
        machineProviderId: null,
        id: "git-worktree",
        pluginId: "environment-git-worktree",
        acceptsEmptyInputs: true,
        machineAvailability: {},
        availability: null,
        displayName: "Worktree",
        description: "Prepare a workspace for this thread.",
        icon: "Folder",
        logoUrl: null,
        requires: {
          projectCheckout: true,
          gitCheckout: true,
          gitRemote: false,
          projectless: false,
        },
        inputs: null,
      }}
    />,
  );
  expect(
    view.container.querySelector('[data-override="git-worktree"]'),
  ).not.toBeNull();
});

it("remounts the same provider component on reload and restores fallback on unload", () => {
  let mounts = 0;
  function Mark() {
    const [generation] = useState(() => ++mounts);
    return <svg data-generation={generation} />;
  }
  const setup = (app: PluginAppBuilder) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "env",
      icon: Mark,
    });
  const view = render(
    <ProviderIcon providerKind="agent" provider={{ id: "env" }} />,
  );
  expect(view.container.querySelector('[data-icon="Code"]')).not.toBeNull();
  register(setup);
  expect(view.container.querySelector('[data-generation="1"]')).not.toBeNull();
  register(setup);
  expect(view.container.querySelector('[data-generation="2"]')).not.toBeNull();
  act(() => removePluginSlotRegistrations("acme"));
  expect(view.container.querySelector('[data-icon="Code"]')).not.toBeNull();
});

it("contains throwing overrides and recovers after reload", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const view = render(
    <ProviderIcon
      providerKind="agent"
      provider={{ id: "acme", logoUrl: "/mark.svg" }}
    />,
  );
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: () => {
        throw new Error("broken artwork");
      },
    }),
  );
  expect(view.container.querySelector("[data-provider-logo]")).not.toBeNull();
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: () => <svg data-recovered="" />,
    }),
  );
  expect(view.container.querySelector("[data-recovered]")).not.toBeNull();
});

it("breaks recursive provider overrides at their declared artwork", () => {
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: () => (
        <ProviderIcon
          providerKind="agent"
          provider={{ id: "acme", icon: { glyph: "Check" } }}
        />
      ),
    }),
  );
  const view = render(
    <ProviderIcon providerKind="agent" provider={{ id: "acme" }} />,
  );
  expect(view.container.querySelector('[data-icon="Check"]')).not.toBeNull();
});

it("escapes asset URLs and applies only valid theme tints", () => {
  const view = render(
    <ProviderIcon
      providerKind="agent"
      provider={{
        id: "acme",
        logoUrl: '/mark".svg',
        strings: { iconTint: { light: "#123456", dark: "#abcdef" } },
      }}
      aria-label="Acme"
    />,
  );
  const mask = view.container.querySelector<HTMLElement>(
    "[data-provider-logo]",
  );
  expect(mask?.style.maskImage).toContain('\\"');
  expect(view.getByRole("img").style.color).toBe(
    "light-dark(rgb(18, 52, 86), rgb(171, 205, 239))",
  );
  view.rerender(
    <ProviderIcon
      providerKind="agent"
      provider={{
        id: "acme",
        strings: { iconTint: { light: "url(evil)", dark: "red" } },
      }}
      aria-label="Acme"
    />,
  );
  expect(view.getByRole("img").style.color).toBe("");
});

it("allows a provider override to render another kind with the same id", () => {
  register((app) => {
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "shared",
      icon: () => (
        <ProviderIcon providerKind="machine" provider={{ id: "shared" }} />
      ),
    });
    app.slots.experimental_providerIcon({
      providerKind: "machine",
      providerId: "shared",
      icon: () => <svg data-cross-kind="machine" />,
    });
  });
  const view = render(
    <ProviderIcon providerKind="agent" provider={{ id: "shared" }} />,
  );
  expect(
    view.container.querySelector('[data-cross-kind="machine"]'),
  ).not.toBeNull();
});

it("gives a plugin's icon the thread's model and adds its label to the name", () => {
  const Label = ({ id, model }: { id: string; model?: string | null }) =>
    pluginSdkAppImplementation.experimental_useProviderIconLabel({
      providerKind: "agent",
      provider: { id, displayName: "Acme" },
      model,
    });
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: ({ model }) => <svg data-model={model ?? "none"} />,
      modelLabel: (model) => {
        if (model === "broken") throw new Error("no label");
        return model === "maker/one" ? "Maker" : null;
      },
    }),
  );
  const show = (id: string, model?: string | null) => {
    const view = render(
      <>
        <ProviderIcon providerKind="agent" provider={{ id }} model={model} />
        <Label id={id} model={model} />
      </>,
    );
    const shown = [
      view.container.querySelector("[data-model]")?.getAttribute("data-model"),
      view.container.textContent,
    ];
    view.unmount();
    return shown;
  };
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(show("acme", "maker/one")).toEqual(["maker/one", "Acme, Maker"]);
  expect(show("acme", "maker/two")).toEqual(["maker/two", "Acme"]);
  expect(show("acme", null)).toEqual(["none", "Acme"]);
  expect(show("acme", "broken")).toEqual(["broken", "Acme"]);
  expect(show("other", "maker/one")).toEqual([undefined, "Acme"]);
  logged.mockRestore();
});

it("draws a provider's icon as the plugin that added it", () => {
  const Owner = () => (
    <svg data-owner={pluginSdkAppImplementation.experimental_usePluginId()} />
  );
  register((app) =>
    app.slots.experimental_providerIcon({
      providerKind: "agent",
      providerId: "acme",
      icon: Owner,
    }),
  );
  const view = render(
    <ProviderIcon providerKind="agent" provider={{ id: "acme" }} />,
  );
  expect(view.container.querySelector('[data-owner="acme"]')).not.toBeNull();
});

it("scopes the header control and identity to an existing thread of the registered agent", () => {
  register((app) =>
    app.slots.experimental_providerIcon({
      providerId: "acme",
      providerKind: "agent",
      icon: ({ threadId }) => <span>{threadId ?? "new"}</span>,
      threadHeader: ({ threadId }) => <button>{threadId}</button>,
    }),
  );
  const view = render(
    <>
      <ProviderIcon providerKind="agent" provider={{ id: "acme" }} />
      <ProviderIcon
        providerKind="agent"
        provider={{ id: "acme" }}
        threadId="existing"
      />
      <ProviderThreadHeader providerId="acme" threadId="existing" />
      <ProviderThreadHeader providerId="other" threadId="other" />
    </>,
  );
  expect(view.getByText("new")).toBeDefined();
  expect(view.getAllByText("existing")).toHaveLength(2);
  expect(view.getByRole("button").textContent).toBe("existing");
  act(() => removePluginSlotRegistrations("acme"));
  expect(view.queryByRole("button")).toBeNull();
});
