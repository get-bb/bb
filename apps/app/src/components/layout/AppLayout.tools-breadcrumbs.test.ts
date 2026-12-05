import { describe, expect, it } from "vitest";
import {
  resolvePluginsWorkspaceHeaderMeta,
  resolveToolsBreadcrumbs,
} from "@/components/tools/tools-navigation";

describe("resolveToolsBreadcrumbs", () => {
  it("includes the selected collection tab", () => {
    expect(resolveToolsBreadcrumbs("/plugins")).toEqual([
      { label: "Plugins", to: "/plugins" },
      { label: "Browse" },
    ]);
    expect(resolveToolsBreadcrumbs("/plugins", "?view=create")).toEqual([
      { label: "Plugins", to: "/plugins" },
      { label: "Create a plugin" },
    ]);
    expect(resolveToolsBreadcrumbs("/plugins", "?view=installed")).toEqual([
      { label: "Plugins", to: "/plugins" },
      { label: "Installed" },
    ]);
  });

  it("makes every detail ancestor clickable and keeps the resource passive", () => {
    expect(resolveToolsBreadcrumbs("/plugins/ui-patterns")).toEqual([
      { label: "Plugins", to: "/plugins" },
      { label: "Browse", to: "/plugins" },
      { label: "ui-patterns" },
    ]);
    expect(
      resolveToolsBreadcrumbs(
        "/plugins/ui-patterns",
        "?view=installed",
        "UI Patterns",
      ),
    ).toEqual([
      { label: "Plugins", to: "/plugins" },
      { label: "Installed", to: "/settings/plugins" },
      { label: "UI Patterns" },
    ]);
    expect(
      resolveToolsBreadcrumbs(
        "/plugins/automations/automations/personal/weekly-review",
      ),
    ).toBeNull();
  });

  it("leaves the Skills plugin panel to its plugin", () => {
    expect(resolveToolsBreadcrumbs("/plugins/bb--skills/library")).toBeNull();
    expect(resolveToolsBreadcrumbs("/skills")).toBeNull();
  });
});

describe("resource workspace headers", () => {
  it("gives Plugins ownership of only the Plugins header", () => {
    expect(resolvePluginsWorkspaceHeaderMeta("/plugins")).toEqual({
      kind: "section-title",
      title: "Plugins",
    });
    expect(resolvePluginsWorkspaceHeaderMeta("/skills/registry")).toBeNull();
    expect(
      resolvePluginsWorkspaceHeaderMeta("/plugins/bb--skills/library"),
    ).toBeNull();
  });

  it("keeps plugin creation inside the Plugins header", () => {
    expect(
      resolvePluginsWorkspaceHeaderMeta("/plugins", "?view=create"),
    ).toEqual({
      kind: "breadcrumbs",
      breadcrumbs: [
        { label: "Plugins", to: "/plugins" },
        { label: "Create a plugin" },
      ],
    });
  });

  it("claims nothing outside the Plugins workspace", () => {
    expect(resolvePluginsWorkspaceHeaderMeta("/")).toBeNull();
  });
});
