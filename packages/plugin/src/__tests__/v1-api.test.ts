import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk";
import type { AppContext } from "../app.js";
import type * as Core from "../core.js";
import type * as Experimental from "../experimental.js";
import * as experimentalUi from "../experimental-ui.js";
import type { HostCall, HostContext } from "../host.js";
import { coreEvents } from "../internal/core-services.js";
import {
  v1Api,
  v1AppExports,
  v1Hooks,
  v1ServerExports,
  v1UiExports,
} from "../internal/v1-api.js";
import * as app from "../app.js";
import * as server from "../server.js";
import type { ServerContext } from "../server.js";
import type * as Views from "../shell.js";
import type { Service } from "../contract.js";
import * as ui from "../ui.js";

type Exported = typeof Core & typeof Experimental & typeof Views;
type Services = {
  [K in keyof Exported]: Exported[K] extends Service ? Exported[K] : never;
}[keyof Exported];
type Own = readonly Service[];
type Contexts = {
  bb: ServerContext<readonly Services[], Own, Own>;
  app: AppContext<readonly Services[], Own>;
  host: HostContext & { readonly call: HostCall };
};
type Step<T, K extends string> = K extends `${infer Name}()`
  ? Name extends keyof T
    ? T[Name] extends (...args: never[]) => infer R
      ? R
      : never
    : never
  : K extends keyof T
    ? T[K]
    : never;
type At<T, Path extends string> = Path extends `${infer Head}.${infer Rest}`
  ? At<Step<T, Head>, Rest>
  : Step<T, Path>;
type Side<Name> = Name extends `${infer S extends keyof Contexts}.${string}`
  ? Contexts[S]
  : never;
type Missing = {
  [Name in keyof typeof v1Api]: (typeof v1Api)[Name]["to"] extends infer Path
    ? Path extends string
      ? [At<Side<Name>, Path>] extends [never]
        ? Name
        : never
      : never
    : never;
}[keyof typeof v1Api];

/** What V1's `useSdk()` had, by the name of the same call in `bb.sdk`. */
type MissingInApp = {
  [Name in keyof typeof v1Api]: Name extends `bb.sdk.${infer Path}`
    ? [At<PluginBrowserBbSdk, Path>] extends [never]
      ? never
      : (typeof v1Api)[Name]["to"] extends infer Now extends string
        ? [At<Contexts["app"], Now>] extends [never]
          ? Name
          : never
        : Name
    : never;
}[keyof typeof v1Api];

interface Row {
  readonly name: string;
  readonly kind: string;
  readonly preview?: boolean;
}
const sdk = fileURLToPath(new URL("../../../plugin-sdk", import.meta.url));

describe("V1 coverage", () => {
  it("points every V1 call at something that exists", () => {
    expectTypeOf<Missing>().toBeNever();
    expectTypeOf<MissingInApp>().toBeNever();
  });

  it("covers every V1 call, event, hook and app export", async () => {
    const { inspectSdk } = (await import(
      `${sdk}/scripts/parity-surface.mjs`
    )) as { inspectSdk(root: string): Row[] };
    const rows = inspectSdk(sdk).filter((row) => !row.preview);
    const calls = rows.filter(
      ({ kind }) => kind === "method" || kind === "property",
    );
    expect(calls.map(({ name }) => name).sort()).toEqual(
      Object.keys(v1Api).sort(),
    );
    const lost = (entry: string, moved: object, ...modules: object[]) =>
      rows
        .filter(({ kind, name }) => kind === "value" && name.startsWith(entry))
        .map(({ name }) => name.slice(entry.length))
        .filter((name) => {
          const plain = name
            .replace(/^experimental_/, "")
            .replace(/^PluginRpc|^Plugin(?=Cli)|^PLUGIN_|^Bb(?=Http)/, "");
          return !(name in moved) && !modules.some((module) => plain in module);
        });
    expect(lost("./app#", v1AppExports, app, ui, experimentalUi)).toEqual([]);
    expect(lost(".#", v1ServerExports, server, experimentalUi)).toEqual([]);
    for (const hook of Object.values(v1Hooks))
      expect(coreEvents).toHaveProperty([hook]);
  }, 120_000);

  it("lists every export that only changed module and name", async () => {
    for (const [module, names] of Object.entries(v1UiExports)) {
      const file = module.slice(module.lastIndexOf("/") + 1);
      const source = await readFile(
        new URL(`../${file}.ts`, import.meta.url),
        "utf8",
      );
      const exported = [
        ...source.matchAll(
          /export (?:type )?\{([^}]*)\} from "@get-bb\/plugin-sdk\/app"/gu,
        ),
      ].flatMap(([, list = ""]) =>
        list
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      );
      expect(names).toEqual(expect.arrayContaining(exported));
      const slotTypes =
        /export type \{([^}]*)\} from "@get-bb\/plugin-sdk\/internal\/graph-types"/u.exec(
          source,
        )?.[1];
      const values = file === "ui" ? ui : experimentalUi;
      for (const name of names.filter((name) => !exported.includes(name))) {
        const now = name.split(" ").at(-1)!;
        if (!(now in values))
          expect(slotTypes).toMatch(new RegExp(`\\b${now}\\b`));
      }
    }
  });
});
