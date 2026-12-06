import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PLUGIN_SHELL_SUMMARY_VERSION,
  pluginShellSummaryResponseSchema,
  toPluginShellSummary,
} from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const BASE = "http://127.0.0.1:3334";
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M4 4h16v16H4z"/></svg>`;

const SERVER_SOURCE = `
  export default function plugin(bb: any) {
    bb.settings.define({
      teamKey: { type: "string", label: "Team key", default: "ENG" },
    });
    bb.background.schedule("poll", "*/5 * * * *", async () => {});
    bb.agents.registerTool({
      name: "lookup_issue",
      description: "A long agent tool description the shell never needs",
      parameters: { type: "object" },
      execute: () => "ok",
    });
  }
`;

async function writeBusyPlugin(rootDir: string): Promise<void> {
  await mkdir(join(rootDir, "icons"), { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-busy",
      version: "0.3.0",
      bb: {
        name: "Busy",
        description: "Settings, a schedule, a tool and declared icons.",
        branding: {
          icon: "Zap",
          experimental_icons: { stamp: "./icons/stamp.svg" },
        },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), SERVER_SOURCE);
  await writeFile(join(rootDir, "icons", "stamp.svg"), SVG);
}

function recordPreparedSql(harness: TestAppHarness): {
  statements: string[];
  restore: () => void;
} {
  const statements: string[] = [];
  const client = harness.db.$client;
  const prepare = client.prepare.bind(client);
  const spy = vi.spyOn(client, "prepare").mockImplementation((source) => {
    statements.push(source);
    return prepare(source);
  });
  return { statements, restore: () => spy.mockRestore() };
}

describe("plugin shell summary", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    harness = await createTestAppHarness();
  });

  afterEach(async () => {
    await harness.pluginService.stop();
    await harness.cleanup();
  });

  it("projects the installed list exactly, for enabled and disabled plugins alike", async () => {
    const rootDir = join(harness.config.dataDir, "fixtures", "bb-plugin-busy");
    await writeBusyPlugin(rootDir);
    const entry = await harness.pluginService.installPath(rootDir);
    expect(entry.status, entry.statusDetail ?? "").toBe("running");
    expect(entry.schedules).toHaveLength(1);
    expect(entry.capabilities.length).toBeGreaterThan(0);
    expect(entry.hasSettings).toBe(true);

    const enabled = harness.pluginService.shellSummary();
    expect(enabled).toEqual({
      version: PLUGIN_SHELL_SUMMARY_VERSION,
      plugins: harness.pluginService.list().map(toPluginShellSummary),
    });
    expect(
      enabled.plugins.find((plugin) => plugin.id === "busy"),
    ).toMatchObject({ hasSettings: true, icon: "Zap", icons: entry.icons });

    await harness.pluginService.setEnabled("busy", false);
    const disabled = harness.pluginService.shellSummary();
    expect(disabled).toEqual({
      version: PLUGIN_SHELL_SUMMARY_VERSION,
      plugins: harness.pluginService.list().map(toPluginShellSummary),
    });
    expect(
      disabled.plugins.find((plugin) => plugin.id === "busy"),
    ).toMatchObject({
      enabled: false,
      status: "disabled",
      icon: "Zap",
      icons: entry.icons,
      iconUrl: entry.iconUrl,
    });
  });

  it("serves the summary over HTTP in the versioned envelope", async () => {
    const rootDir = join(harness.config.dataDir, "fixtures", "bb-plugin-busy");
    await writeBusyPlugin(rootDir);
    await harness.pluginService.installPath(rootDir);

    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/shell-summary`,
    );

    expect(response.status).toBe(200);
    const body = pluginShellSummaryResponseSchema.parse(await response.json());
    expect(body).toEqual(harness.pluginService.shellSummary());
    expect(JSON.stringify(body)).not.toContain("lookup_issue");
    expect(JSON.stringify(body)).not.toContain('"schedules"');
  });

  it("reads no schedule, catalog or source-install rows to build the summary", async () => {
    const rootDir = join(harness.config.dataDir, "fixtures", "bb-plugin-busy");
    await writeBusyPlugin(rootDir);
    await harness.pluginService.installPath(rootDir);
    const managementTables = [
      "plugin_schedules",
      "plugin_source_installs",
      "plugin_marketplaces",
    ];

    const full = recordPreparedSql(harness);
    harness.pluginService.list();
    full.restore();
    const shell = recordPreparedSql(harness);
    harness.pluginService.shellSummary();
    shell.restore();

    expect(
      managementTables.filter((table) =>
        full.statements.some((sql) => sql.includes(`"${table}"`)),
      ),
    ).toEqual(["plugin_schedules", "plugin_source_installs"]);
    expect(
      shell.statements.filter((sql) =>
        managementTables.some((table) => sql.includes(`"${table}"`)),
      ),
    ).toEqual([]);
    expect(shell.statements.length).toBeGreaterThan(0);
  });
});
