import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  describeSdkMethod,
  describeSdkMethodInFull,
  findSdkMethod,
  listSdkAreas,
  listSdkMethods,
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

  const PATH_KINDS = { includeFiles: "true", includeDirectories: "false" };
  const NUMBER_LIKE_ARGUMENTS: {
    method: string;
    param: string;
    rest: Record<string, unknown>;
  }[] = [
    {
      method: "threads.events.list",
      param: "limit",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.events.list",
      param: "afterSeq",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.events.list",
      param: "beforeSeq",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.events.wait",
      param: "afterSeq",
      rest: { threadId: "thr_1", type: "x", waitMs: 0 },
    },
    {
      method: "threads.events.wait",
      param: "waitMs",
      rest: { threadId: "thr_1", type: "x" },
    },
    {
      method: "threads.timeline",
      param: "segmentLimit",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.timeline",
      param: "beforeAnchorSeq",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.timelineTurnSummaryDetails",
      param: "sourceSeqStart",
      rest: { threadId: "thr_1", turnId: "turn", sourceSeqEnd: 2 },
    },
    {
      method: "threads.timelineTurnSummaryDetails",
      param: "sourceSeqEnd",
      rest: { threadId: "thr_1", turnId: "turn", sourceSeqStart: 1 },
    },
    {
      method: "threads.search",
      param: "limitPerGroup",
      rest: { query: "words" },
    },
    {
      method: "threads.promptHistory",
      param: "limit",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.storageFiles",
      param: "limit",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.storagePaths",
      param: "limit",
      rest: { threadId: "thr_1", ...PATH_KINDS },
    },
    { method: "projects.files", param: "limit", rest: { projectId: "proj_1" } },
    {
      method: "projects.paths",
      param: "limit",
      rest: { projectId: "proj_1", ...PATH_KINDS },
    },
    {
      method: "projects.branches",
      param: "limit",
      rest: { projectId: "proj_1", hostId: "host_1" },
    },
    {
      method: "projects.promptHistory",
      param: "limit",
      rest: { projectId: "proj_1" },
    },
    {
      method: "environments.paths",
      param: "limit",
      rest: { environmentId: "env_1", ...PATH_KINDS },
    },
    { method: "experimental_promptHistory.list", param: "limit", rest: {} },
  ];

  it("takes a size, a sequence number or a wait as a number or a decimal string, and nothing else", () => {
    for (const { method: name, param, rest } of NUMBER_LIKE_ARGUMENTS) {
      const label = `${name} ${param}`;
      for (const value of [50, "50"]) {
        expect(problems(name, { ...rest, [param]: value }), label).toEqual([]);
      }
      expect(problems(name, { ...rest, [param]: true }), label).toEqual([
        `args.${param}: expected a string, got true`,
      ]);
    }
  });

  const TURN = { turnId: "turn", sourceSeqStart: 1, sourceSeqEnd: 2 };
  const BOOLEAN_LIKE_ARGUMENTS: {
    method: string;
    param: string;
    rest: Record<string, unknown>;
  }[] = [
    { method: "threads.count", param: "includeArchived", rest: {} },
    { method: "threads.count", param: "includeHidden", rest: {} },
    {
      method: "threads.timeline",
      param: "includeNestedRows",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.timeline",
      param: "deferContent",
      rest: { threadId: "thr_1" },
    },
    {
      method: "threads.timelineTurnSummaryDetails",
      param: "deferContent",
      rest: { threadId: "thr_1", ...TURN },
    },
    {
      method: "threads.storagePaths",
      param: "includeFiles",
      rest: { threadId: "thr_1", includeDirectories: true },
    },
    {
      method: "threads.storagePaths",
      param: "includeDirectories",
      rest: { threadId: "thr_1", includeFiles: true },
    },
    {
      method: "projects.paths",
      param: "includeFiles",
      rest: { projectId: "proj_1", includeDirectories: true },
    },
    {
      method: "projects.paths",
      param: "includeDirectories",
      rest: { projectId: "proj_1", includeFiles: true },
    },
    {
      method: "environments.paths",
      param: "includeFiles",
      rest: { environmentId: "env_1", includeDirectories: true },
    },
    {
      method: "environments.paths",
      param: "includeDirectories",
      rest: { environmentId: "env_1", includeFiles: true },
    },
  ];

  it('takes a flag that travels in a query as a boolean or as "true" or "false", and nothing else', () => {
    for (const { method: name, param, rest } of BOOLEAN_LIKE_ARGUMENTS) {
      const label = `${name} ${param}`;
      for (const value of [true, false, "true", "false"]) {
        expect(problems(name, { ...rest, [param]: value }), label).toEqual([]);
      }
      expect(problems(name, { ...rest, [param]: 1 }), label).toEqual([
        `args.${param}: expected a boolean, got 1`,
      ]);
      expect(problems(name, { ...rest, [param]: "yes" }), label).toEqual([
        `args.${param}: expected a boolean, got "yes"`,
      ]);
    }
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
      'args.mode: expected one of "auto", "queue-if-active", "start", "steer", "steer-if-active", "steer-if-supported", got "soon"',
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

  it("checks each value of a keyed record, such as the answers to a question", () => {
    const answer = (value: unknown) =>
      problems("threads.interactions.resolve", {
        threadId: "thr_1",
        interactionId: "pint_1",
        resolution: { kind: "user_answer", answers: { "toolu_1:q-1": value } },
      });
    expect(answer({ selected: ["toolu_1:q-1:option-1"] })).toEqual([]);
    expect(answer("red").join("\n")).toContain(
      "args.resolution.answers.toolu_1:q-1: expected an object, got a string",
    );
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

describe("telling of the SDK on request", () => {
  it("tells the whole of every method: its arguments to the last field, each named type once, and what it returns", () => {
    for (const entry of SDK_CATALOG.methods) {
      const told = describeSdkMethodInFull(SDK_CATALOG, entry);
      expect(told.length, entry.name).toBeLessThan(8_000);
      expect(
        told.startsWith(
          `${entry.name}(${entry.params.map((param) => `${param.name}${param.optional ? "?" : ""}`).join(", ")})`,
        ),
        entry.name,
      ).toBe(true);
      expect(told, entry.name).toContain(`\nReturns: ${entry.returns}`);
      expect(told.includes("Cannot be called from a script."), entry.name).toBe(
        entry.blocked !== undefined,
      );
      expect(told, entry.name).not.toContain("{…}");
    }
    const spawn = describeSdkMethodInFull(SDK_CATALOG, method("threads.spawn"));
    expect(spawn).toContain(
      '\n      baseBranch: {\n        kind: "named";\n        name: string;\n      } | {\n        kind: "default";\n      };\n      type: "managed-worktree";\n',
    );
    expect(spawn).toContain(
      "\n  input: ({\n    mentions: {\n      end: number;",
    );
    expect(spawn).toContain(
      "\n  pluginMetadata?: { [key: string]: unknown };\n",
    );
    const named = describeSdkMethodInFull(
      SDK_CATALOG,
      method("experimental_access.pairDevice"),
    );
    expect(named).toContain(
      "\n  signer: DpopSigner;\n}\n\nTypes named above:\nDpopPublicJwk = {\n",
    );
    expect(named.split("DpopSigner = {")).toHaveLength(2);
    expect(named).toContain("\n  publicJwk: DpopPublicJwk;\n");
    expect(
      describeSdkMethodInFull(SDK_CATALOG, method("hosts.createJoinCode")),
    ).toContain("hosts.createJoinCode()\nTakes no arguments.\n\nReturns: ");
    const two = SDK_CATALOG.methods.find((entry) => entry.params.length > 1);
    expect(
      two === undefined ? "" : describeSdkMethodInFull(SDK_CATALOG, two),
    ).toContain("Pass `args` as the array of them, in this order.");
  });

  it("lists every method once under its area, a line each that stays short, and an area inside an area by its prefix", () => {
    const areas = listSdkAreas(SDK_CATALOG);
    for (const entry of SDK_CATALOG.methods) {
      const lines = (listSdkMethods(SDK_CATALOG, entry.area) ?? "").split("\n");
      expect(
        lines.filter((line) => line.startsWith(`${entry.name}(`)),
        entry.name,
      ).toHaveLength(1);
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(240);
      expect(areas).toContain(`${entry.area} (`);
    }
    expect(listSdkMethods(SDK_CATALOG, "threads.events")?.split("\n")).toEqual([
      expect.stringMatching(/^\d+ methods of threads\.events, /u),
      ...SDK_CATALOG.methods
        .filter((entry) => entry.name.startsWith("threads.events."))
        .map((entry) => expect.stringContaining(`${entry.name}(`)),
    ]);
    expect(listSdkMethods(SDK_CATALOG, "threads")).toContain(
      "\nthreads.archive(args: { ",
    );
    expect(listSdkMethods(SDK_CATALOG, "thread")).toBeUndefined();
    expect(listSdkMethods(SDK_CATALOG, "threads.get")).toBeUndefined();
  });
});
