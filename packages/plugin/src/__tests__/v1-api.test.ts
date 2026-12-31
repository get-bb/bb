import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  BbPluginApi,
  PluginAppBuilder,
  PluginBrowserBbSdk,
} from "@get-bb/plugin-sdk";
import ts from "typescript";
import type { AppContext } from "../app.js";
import type * as BbOnly from "../bb-only/index.js";
import type * as Core from "../core.js";
import * as root from "../index.js";
import type { HostCall, HostContext } from "../host.js";
import { coreEvents } from "../internal/core-services.js";
import {
  plainName,
  v1Api,
  v1AppExports,
  v1Entries,
  v1Hooks,
  v1HostExports,
  v1RootExports,
  v1ServerExports,
  v1TestingExports,
  v1UiExports,
} from "../internal/v1-api.js";
import * as app from "../app.js";
import * as server from "../server.js";
import type { ServerContext } from "../server.js";
import type * as More from "../services.js";
import type * as Views from "../shell.js";
import type { Service } from "../contract.js";
import * as ui from "../ui.js";

// Sharing is new, and only for the plugins that ship with bb.
type Exported = typeof Core &
  typeof More &
  typeof Views &
  Pick<typeof BbOnly, "Sharing">;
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

type PlainName<K> = K extends
  | `experimental_${infer Name}`
  | `internal_DO_NOT_USE_${infer Name}`
  ? Name
  : K;
type Names<T> = T extends unknown
  ? T extends string | null | undefined
    ? never
    : PlainName<keyof T>
  : never;
type Value<T, K> = T extends unknown
  ? { [P in keyof T as PlainName<P>]: T[P] } extends infer Q
    ? K extends keyof Q
      ? Q[K]
      : never
    : never
  : never;
type First<F> = F extends (first: infer A, ...rest: never[]) => unknown
  ? A
  : never;
/** What a callback received, or a component's props. Services took the place of `Moved`. */
type Lost<Old, New, Moved> = {
  [K in Names<Old> & string]: K extends Names<New>
    ? Exclude<Names<First<Value<Old, K>>>, Names<First<Value<New, K>>> | Moved>
    : K;
}[Names<Old> & string];
type V1 = { app: PluginAppBuilder; bb: BbPluginApi };
/** ctx.composer.active() is the composer of an action that doesn't come with its own. */
type Injected<Name> =
  | "sdk"
  | "navigate"
  | "threadRequests"
  | (Name extends `app.composer.${string}` | "app.slots.messageAction"
      ? never
      : "composer");
/** Registrations that have another shape now. */
type Reshaped =
  // An effect returns its cleanup.
  | "app.contentScripts.register"
  // Two overloads: an action, and one with a component.
  | "app.experimental_sidebarFooter.register"
  // Its old form, with title and run.
  | "app.slots.sidebarFooterAction"
  // One tab for every side panel, and one item for the context row and card.
  | "app.slots.experimental_newThreadPanelAction"
  | "app.slots.experimental_threadContextCardRow"
  | "app.slots.experimental_threadContextCardSection"
  | "app.slots.experimental_threadContextSegment"
  // The questions are a contract, and the component goes with it.
  | "app.slots.pendingInteraction"
  | "bb.ui.requestInput"
  // `parameters` is `input`.
  | "bb.agents.registerTool"
  // Services took their place.
  | "bb.hosts.experimental_client"
  | "bb.rpc.experimental_invalidate"
  | "bb.rpc.register"
  // Part of definePlugin.
  | "bb.settings.define";
type RegistrationTarget<Name extends keyof typeof v1Api> =
  | (typeof v1Api)[Name]["to"]
  | (Name extends "app.slots.experimental_providerIcon"
      ? "shell.agentPresentation.add"
      : never);
type LostInput = {
  [Name in keyof typeof v1Api]: Name extends Reshaped | `bb.sdk.${string}`
    ? never
    : Name extends `${infer S extends keyof V1}.${infer Path}`
      ? [
          Lost<
            First<At<V1[S], Path>>,
            First<At<Contexts[S], RegistrationTarget<Name>>>,
            Injected<Name>
          >,
        ] extends [never]
        ? never
        : Name
      : never;
}[keyof typeof v1Api];

/** V1 types that no import has under the same name. */
const plumbing: readonly RegExp[] = [
  // What the `add` of a slot takes.
  /Registration(?:Base)?$/u,
  // The types of your own contract.
  /Rpc/u,
  // ctx, its services and the handlers of ctx.on.
  /^(?:Bb)?Plugin(?:Api|App\w*|SdkApp|BbSdk|BrowserBbSdk|BoundThreadsArea|ServerApi|StatusApi|Ui|Events|Machines|Realtime|KvStorage|Settings\w*|ContentScript\w*|MessageActionContext)$/u,
  /Hook|^PluginThreadEvent|DesktopBrowsersArea$/u,
  // Options of `bb.cli`, which ctx.cli takes in the same form.
  /^PluginCli/u,
  // bb's own setup guide.
  /^InternalDoNotUse/u,
  /^ExperimentalHostSignalEvent$|^ExperimentalFixedTabTargetContract$/u,
  // One type for both menus: ComposerMenuItem.
  /^Composer(?:Plus|Send)MenuItem$/u,
];

interface Row {
  readonly name: string;
  readonly kind: string;
}
const sdk = fileURLToPath(new URL("../../../plugin-sdk", import.meta.url));

describe("V1 coverage", () => {
  it("points every V1 call at something that exists", () => {
    expectTypeOf<Missing>().toBeNever();
    expectTypeOf<MissingInApp>().toBeNever();
    expectTypeOf<LostInput>().toBeNever();
    expectTypeOf<At<Contexts["app"], "composer.active">>().not.toBeNever();
  });

  it("covers every V1 call, event, hook and app export", async () => {
    const { v1Surface } = (await import(`${sdk}/scripts/v1-surface.mjs`)) as {
      v1Surface(root: string): Row[];
    };
    const rows = v1Surface(sdk);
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
    expect(lost("./app#", v1AppExports, app, ui, root)).toEqual([]);
    expect(
      lost(".#", { ...v1ServerExports, ...v1AppExports }, server, ui, root),
    ).toEqual([]);
    for (const hook of Object.values(v1Hooks))
      expect(coreEvents).toHaveProperty([hook]);
  }, 120_000);

  it("has every V1 import", async () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const typesOf = async (dir: string) =>
      Object.entries(
        (
          JSON.parse(await readFile(`${dir}/package.json`, "utf8")) as {
            exports: Record<string, { types: string }>;
          }
        ).exports,
      )
        .filter(([name]) => !/^\.\/(?:internal|bb-only)|acp-next/u.test(name))
        .map(([name, { types }]) => ({ name, path: `${dir}/${types}` }));
    const [old, now] = [await typesOf(sdk), await typesOf(root)];
    const program = ts.createProgram(
      [...old, ...now].map(({ path }) => path),
      {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2023,
        jsx: ts.JsxEmit.ReactJSX,
        skipLibCheck: true,
        types: ["node"],
      },
    );
    const checker = program.getTypeChecker();
    const names = (path: string) =>
      checker
        .getExportsOfModule(
          checker.getSymbolAtLocation(program.getSourceFile(path)!)!,
        )
        .map(({ name }) => name);
    const has = new Map(
      now.map(({ name, path }) => [
        `@get-bb/plugin${name.slice(1)}`,
        new Set(names(path)),
      ]),
    );
    const everywhere = new Set([...has.values()].flatMap((all) => [...all]));
    const reshaped = {
      ...v1AppExports,
      ...v1ServerExports,
      ...v1HostExports,
      ...v1RootExports,
      ...v1TestingExports,
    };
    for (const name of Object.values(v1RootExports))
      expect(has.get("@get-bb/plugin")).toContain(name);
    for (const { name: entry, path } of old) {
      const module = `@get-bb/plugin-sdk${entry.slice(1)}`;
      const moved = Object.entries(v1Entries).find(([from]) => from === module);
      const there = moved ? has.get(moved[1])! : everywhere;
      const forms = (name: string) => [
        name,
        plainName(name),
        plainName(name).replace(/^(?:Plugin|PLUGIN_|Bb)/u, ""),
      ];
      const lost = names(path).filter(
        (name) =>
          !(name in reshaped) &&
          !forms(name).some((form) => there.has(form)) &&
          (moved || !plumbing.some((pattern) => pattern.test(name))),
      );
      expect({ module, lost }).toEqual({ module, lost: [] });
    }
  }, 60_000);

  it("lists every export that only changed module and name", async () => {
    const source = await readFile(new URL("../ui.ts", import.meta.url), "utf8");
    const lists = (from: string) =>
      [
        ...source.matchAll(/export (?:type )?\{([^}]*)\} from "([^"]+)"/gu),
      ].flatMap(([, list = "", module]) =>
        module === from
          ? list
              .split(",")
              .map((name) => name.trim())
              .filter((name) => name !== "")
          : [],
      );
    const exported = lists("@get-bb/plugin-sdk/app");
    const slotTypes = [
      ...lists("@get-bb/plugin-sdk/internal/graph-types"),
      ...lists("@get-bb/plugin-sdk/internal/plain-names"),
    ];
    const names: readonly string[] = v1UiExports["@get-bb/plugin/ui"];
    expect(names).toEqual(expect.arrayContaining(exported));
    for (const name of names.filter((name) => !exported.includes(name))) {
      const now = name.split(" ").at(-1)!;
      if (!(now in ui)) expect(slotTypes).toContain(now);
    }
  });
});
