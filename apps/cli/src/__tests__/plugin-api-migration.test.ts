import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planApiMigration } from "../plugin-api-migration.js";

let dir: string | undefined;
afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
});

async function plan(files: Record<string, string>) {
  dir = await mkdtemp(join(tmpdir(), "bb-api-migration-"));
  for (const [name, text] of Object.entries(files))
    await writeFile(join(dir, name), text);
  return planApiMigration(dir);
}
const summary = (
  steps: readonly { line: number; from: string; to: string }[],
) => steps.map(({ line, from, to }) => `${line} ${from} → ${to}`);

describe("bb plugin migrate --api", () => {
  it("moves component imports and renames their uses", async () => {
    const migration = await plan({
      "app.tsx": [
        'import { definePluginApp, experimental_Icon, type PluginNavPanelProps, Markdown, useSettings } from "@get-bb/plugin-sdk/app";',
        "export const Page = (props: PluginNavPanelProps) => <experimental_Icon name={props.path} />;",
        "export const Text = () => <Markdown content={useSettings().values.text + 'Markdown'}></Markdown>;",
        "export default definePluginApp(() => {});",
      ].join("\n"),
    });
    await migration.apply();
    expect(await readFile(join(dir!, "app.tsx"), "utf8")).toBe(
      [
        'import { Ui, Shell } from "@get-bb/plugin";',
        'import { type NavPanelProps } from "@get-bb/plugin/ui";',
        'import { definePluginApp } from "@get-bb/plugin-sdk/app";',
        "export const Page = (props: NavPanelProps) => <Ui.Icon name={props.path} />;",
        "export const Text = () => <Ui.Markdown content={Shell.useSettings().values.text + 'Markdown'}></Ui.Markdown>;",
        "export default definePluginApp(() => {});",
      ].join("\n"),
    );
    expect(summary(migration.steps)).toEqual([
      "1 Ui → Ui in the inject of definePlugin",
      "1 Shell → Shell in the inject of definePlugin",
      "3 definePluginApp → definePlugin from @get-bb/plugin/app",
    ]);
  });

  it("keeps the old local name where the new one is taken", async () => {
    const migration = await plan({
      "app.tsx": [
        'import { experimental_Icon, type ExperimentalIconProps } from "@get-bb/plugin-sdk/app";',
        'import { Ui, type IconProps } from "./icon";',
        "export const icons = [experimental_Icon, Ui];",
        "export type Props = ExperimentalIconProps | IconProps;",
        'export { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";',
      ].join("\n"),
    });
    await migration.apply();
    expect(await readFile(join(dir!, "app.tsx"), "utf8")).toBe(
      [
        'import { Ui as BbUi } from "@get-bb/plugin";',
        'import { type IconProps as ExperimentalIconProps } from "@get-bb/plugin/ui";',
        'import { Ui, type IconProps } from "./icon";',
        "export const icons = [BbUi.Icon, Ui];",
        "export type Props = ExperimentalIconProps | IconProps;",
        'export { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";',
      ].join("\n"),
    );
    expect(summary(migration.steps)).toEqual([
      "1 Ui → Ui in the inject of definePlugin",
      "6 experimental_Icon → Ui.Icon",
    ]);
  });

  it("moves the imports of a provider and a host entry", async () => {
    const migration = await plan({
      "host.ts": [
        'import { experimental_defineProviderBridge, isRecord } from "@get-bb/plugin-sdk/provider-bridge";',
        'import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";',
        'import { experimental_defineHostEntry, type ExperimentalHostPaths } from "@get-bb/plugin-sdk/host";',
        'import type { PluginMachineProviderDefinition } from "@get-bb/plugin-sdk/machine-provider";',
        "export const bridge = experimental_defineProviderBridge(isRecord, spawn);",
      ].join("\n"),
      "host.test.ts": 'vi.mock("@get-bb/plugin-sdk/process", () => ({}));',
    });
    await migration.apply();
    expect(await readFile(join(dir!, "host.ts"), "utf8")).toBe(
      [
        'import { defineProviderBridge, isRecord } from "@get-bb/plugin/provider-bridge";',
        'import { spawnHostProcess as spawn } from "@get-bb/plugin/process";',
        'import { type HostPaths } from "@get-bb/plugin/host";',
        'import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";',
        'import type { MachineProviderDefinition } from "@get-bb/plugin";',
        "export const bridge = defineProviderBridge(isRecord, spawn);",
      ].join("\n"),
    );
    expect(summary(migration.steps)).toEqual([
      "1 mock of @get-bb/plugin-sdk/process → mock of @get-bb/plugin/process",
      "4 experimental_defineHostEntry → definePlugin from @get-bb/plugin/host",
    ]);
  });

  it("lists V1 calls by their new names, and leaves other code alone", async () => {
    const { files, steps } = await plan({
      "server.ts": [
        'import type { BbPluginApi } from "@get-bb/plugin-sdk";',
        "// bb.log.info in a comment",
        "export default (api: BbPluginApi) => {",
        '  api.events.on("thread.idle", () => {});',
        '  api.experimental_hooks.on("message.dispatch", () => {});',
        "  api.onDispose(() => {});",
        "  const { sdk } = api;",
        '  void sdk.threads.get({ threadId: "t" });',
        '  console.log(process.env.HOME, "https://bb.log.info");',
        "  api.sdk",
        "    .threads.list({});",
        "};",
      ].join("\n"),
    });
    expect(files).toEqual([]);
    expect(summary(steps)).toEqual([
      "1 BbPluginApi → the ctx argument of apply",
      '4 events.on("thread.idle") → ctx.on("threads/idle", …)',
      '5 experimental_hooks.on("message.dispatch") → ctx.on("threads/beforeDispatch", …)',
      "6 onDispose → ctx.effect",
      "8 sdk.threads.get → ctx.threads.get",
      "10 sdk.threads.list → ctx.threads.list",
    ]);
  });
});
