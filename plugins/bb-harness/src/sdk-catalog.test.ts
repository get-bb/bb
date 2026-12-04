import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  describeSdkMethod,
  findSdkMethod,
  SDK_CATALOG,
  sdkPageOf,
  suggestSdkMethods,
  validateSdkCall,
  type SdkCatalog,
  type SdkMethod,
} from "./sdk-catalog.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = join(ROOT, "skills/bb-sdk");
const PAGE_LIMIT_BYTES = 36_000;

function method(name: string): SdkMethod {
  const found = findSdkMethod(SDK_CATALOG, name);
  if (found === undefined) {
    throw new Error(`${name} is not in the catalog`);
  }
  return found;
}

function problems(name: string, ...args: unknown[]): string[] {
  return validateSdkCall(SDK_CATALOG, method(name), args);
}

describe("the generated catalog of the bb SDK", () => {
  it.skipIf(process.platform === "win32")(
    "is what the generator makes from the SDK's types today, so a changed SDK fails here until it is generated again",
    () => {
      const result = spawnSync(
        process.execPath,
        [join(ROOT, "scripts/generate-sdk-catalog.mjs"), "--check"],
        { encoding: "utf8" },
      );
      expect(`${result.stdout}${result.stderr}`).toContain(
        "sdk catalog is current",
      );
      expect(result.status).toBe(0);
    },
    60_000,
  );

  it("names every method once, with the everyday ones callable and every refused one saying why", () => {
    const names = SDK_CATALOG.methods.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(200);
    expect(names.join(" ")).not.toMatch(/internal_DO_NOT_USE_/u);
    for (const name of [
      "threads.list",
      "threads.get",
      "threads.send",
      "threads.spawn",
      "projects.list",
      "hosts.list",
      "plugins.callRpc",
      "skills.getContent",
      "terminals.create",
    ]) {
      expect(method(name).blocked, name).toBeUndefined();
    }
    const blocked = SDK_CATALOG.methods.filter(
      (entry) => entry.blocked !== undefined,
    );
    expect(
      blocked.map((entry) => `${entry.blocked?.kind} ${entry.name}`),
    ).toEqual([
      "callback experimental_access.pairDevice",
      "subscribe experimental_desktopBrowsers.subscribe",
      "binary experimental_server.export",
      "binary projects.attachments.read",
      "binary projects.attachments.upload",
      "subscribe subscribe",
      "binary system.transcribeVoice",
      "binary threads.experimental_export",
      "binary threads.experimental_import",
    ]);
    for (const entry of blocked) {
      expect(entry.blocked?.reason.length, entry.name).toBeGreaterThan(40);
    }
  });

  it("keeps the skill an index and pages small enough to read whole, with a page for every method", () => {
    const index = readFileSync(join(SKILL, "SKILL.md"), "utf8");
    expect(index.length).toBeLessThan(12_000);
    expect(index).toMatch(/^---\nname: bb-sdk\ndescription: /u);
    const pages = readdirSync(join(SKILL, "references")).filter((name) =>
      name.endsWith(".md"),
    );
    for (const page of pages) {
      expect(statSync(join(SKILL, "references", page)).size, page).toBeLessThan(
        PAGE_LIMIT_BYTES,
      );
      expect(index, page).toContain(
        page.endsWith(".types.md") ? "references/" : `references/${page}`,
      );
    }
    for (const entry of SDK_CATALOG.methods) {
      const page = sdkPageOf(SDK_CATALOG, entry);
      expect(readFileSync(join(SKILL, page), "utf8"), entry.name).toContain(
        `## ${entry.name}\n`,
      );
    }
  });
});

describe("checking a call against the catalog", () => {
  it("accepts arguments that fit, with or without the optional ones", () => {
    expect(problems("threads.get", { threadId: "thr_1" })).toEqual([]);
    expect(problems("threads.list", { limit: 10, archived: false })).toEqual(
      [],
    );
    expect(problems("plugins.list")).toEqual([]);
    expect(problems("theme.set", "dark")).toEqual([]);
  });

  it("names a missing field, an unknown field with the nearest name, and a wrong kind of value", () => {
    expect(problems("threads.get")).toEqual(["args: missing"]);
    expect(problems("threads.get", {})).toEqual(["args.threadId: missing"]);
    expect(
      problems("threads.list", { limit: "10", projcetId: "p", colour: 1 }),
    ).toEqual([
      'args.limit: expected a number, got "10"',
      "args.projcetId: not a known field; did you mean projectId?",
      "args.colour: not a known field",
    ]);
    expect(problems("threads.get", "thr_1")).toEqual([
      "args: expected an object, got a string",
    ]);
    expect(problems("plugins.list", {}, {})).toEqual([
      "plugins.list takes one argument, got 2",
    ]);
  });

  it("checks a value against the allowed ones, inside arrays and alternatives too", () => {
    expect(
      problems("threads.send", {
        threadId: "thr_1",
        mode: "soon",
        input: [{ type: "text", text: 5, mentions: [] }],
      }),
    ).toEqual([
      "args.input[0].text: expected a string, got 5",
      'args.mode: expected one of "auto", "queue-if-active", "start", "steer", "steer-if-active", got "soon"',
    ]);
    expect(
      problems("threads.spawn", {
        projectId: "p",
        prompt: "go",
        environment: { type: "project-default" },
      }),
    ).toEqual([]);
    expect(
      problems("threads.spawn", {
        projectId: "p",
        prompt: "go",
        environment: { type: "host", workspace: { type: "nowhere" } },
      }).join("\n"),
    ).toContain("args.environment");
  });

  it("refuses a signal, which the tool supplies, and lets free-form values through", () => {
    expect(
      problems("threads.get", { threadId: "t", signal: null }).join(),
    ).toContain("args.signal: leave it out; the tool supplies it");
    expect(
      problems("plugins.updateSettings", {
        pluginId: "p",
        values: { anything: { at: ["all"] } },
      }),
    ).toEqual([]);
    expect(
      problems("plugins.callRpc", { pluginId: "p", method: "m", input: 1 }),
    ).toEqual([]);
  });

  it("follows a named type and cuts a long list of problems short", () => {
    const catalog: SdkCatalog = {
      methods: [
        {
          name: "a.b",
          area: "a",
          doc: "",
          experimental: false,
          params: [
            {
              name: "args",
              optional: false,
              schema: { kind: "ref", name: "Wide" },
              typeText: "Wide",
            },
          ],
          returns: "void",
          takesSignal: false,
        },
      ],
      types: {
        Wide: {
          kind: "object",
          properties: Object.fromEntries(
            Array.from({ length: 12 }, (_, index) => [
              `f${index}`,
              { optional: false, schema: { kind: "string" } },
            ]),
          ),
        },
      },
    };
    const found = validateSdkCall(catalog, catalog.methods[0] as SdkMethod, [
      {},
    ]);
    expect(found).toHaveLength(9);
    expect(found[0]).toBe("args.f0: missing");
    expect(found.at(-1)).toBe("and 4 more");
  });
});

describe("helping with a name", () => {
  it("offers the nearest names for a misspelt or half-remembered one", () => {
    expect(suggestSdkMethods(SDK_CATALOG, "threads.lst")[0]).toBe(
      "threads.list",
    );
    expect(suggestSdkMethods(SDK_CATALOG, "thread.send")).toContain(
      "threads.send",
    );
    expect(suggestSdkMethods(SDK_CATALOG, "hosts.directories")[0]).toBe(
      "hosts.directory",
    );
    expect(suggestSdkMethods(SDK_CATALOG, "spawn")).toContain("threads.spawn");
    expect(suggestSdkMethods(SDK_CATALOG, "nothing like it", 3)).toHaveLength(
      3,
    );
  });

  it("describes a method in one line and names the page that has the rest", () => {
    expect(describeSdkMethod(SDK_CATALOG, method("threads.get"))).toMatch(
      /^threads\.get\(args: \{ .*threadId: string.* \}\)$/u,
    );
    expect(
      describeSdkMethod(SDK_CATALOG, method("threads.spawn")).length,
    ).toBeLessThanOrEqual(600);
    expect(sdkPageOf(SDK_CATALOG, method("threads.get"))).toBe(
      "references/threads.md",
    );
    expect(sdkPageOf(SDK_CATALOG, method("threads.queuedMessages.list"))).toBe(
      "references/threads.queuedMessages.md",
    );
    expect(sdkPageOf(SDK_CATALOG, method("plugins.catalog.search"))).toBe(
      "references/plugins.md",
    );
  });
});
