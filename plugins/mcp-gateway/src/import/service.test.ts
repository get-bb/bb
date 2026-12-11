import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import { createImportService } from "./service.js";
import type { ImportScan } from "./contract.js";

const scope = { hostId: "remote", projectPath: "/project" };
const fixture = (file: string) =>
  readFileSync(new URL("./fixtures/" + file, import.meta.url), "utf8");
function world() {
  const files = new Map<string, string | Error>([
    ["/remote/home/.claude.json", fixture("claude.json")],
    ["/remote/home/.codex/config.toml", fixture("config.toml")],
    ["/remote/home/.config/opencode/opencode.jsonc", fixture("opencode.jsonc")],
    ["/project/.gemini/settings.json", fixture("gemini.json")],
    [
      "/project/.mcp.json",
      JSON.stringify({
        mcpServers: { copy: { url: "https://docs.test/mcp" } },
      }),
    ],
    [
      "/project/opencode.json",
      JSON.stringify({
        mcp: { linked: { type: "remote", url: "https://existing.test/mcp" } },
      }),
    ],
  ]);
  const read = vi.fn(
    async ({ path, hostId }: { path: string; hostId: string }) => {
      expect(hostId).toBe(scope.hostId);
      const value = files.get(path);
      if (value instanceof Error) throw value;
      return value ?? null;
    },
  );
  const service = createImportService({
    host: async () => ({ home: "/remote/home", name: "Remote" }),
    read,
    existing: (url) => (url === "https://existing.test/mcp" ? "linked" : null),
    add: () => {
      throw new Error("unexpected addition");
    },
    addCommand: async (input) => {
      throw new Error(`${input.command} was not found on Remote.`);
    },
  });
  return { files, read, service };
}
function entry(scan: ImportScan, name: string) {
  const match = scan.found.find((e) => e.name === name);
  if (!match) throw new Error("Missing fixture entry " + name);
  return match;
}
describe("reading definitions from agents", () => {
  it("reads both Claude scopes and .mcp.json without looking in unrelated projects", async () => {
    const { service } = world();
    const scan = await service.scan(scope);
    expect(entry(scan, "docs")).toMatchObject({
      source: "claude-user",
      headerNames: ["X-Env", "X-Key"],
      needsValues: ["X-Env", "X-Key"],
      importable: true,
    });
    expect(entry(scan, "p").source).toBe("claude-project");
    expect(
      entry(await service.scan({ ...scope, projectPath: "/project/" }), "p")
        .key,
    ).toBe(entry(scan, "p").key);
    expect(entry(scan, "copy").source).toBe("mcp-json");
    expect(entry(scan, "old")).toMatchObject({
      transport: "sse",
      importable: false,
    });
    expect(entry(scan, "local")).toMatchObject({
      command: "npx",
      args: ["-y", "@scope/files-mcp@1.2.3", "--root", "/srv/data"],
      cwd: null,
      envNames: ["MY_KEY"],
      needsValues: ["MY_KEY"],
      transport: "stdio",
      importable: true,
    });
    expect(scan.found.some((e) => e.name === "other")).toBe(false);
    const noProject = await service.scan({ hostId: "remote" });
    expect(
      noProject.found.some((e) => e.name === "p" || e.name === "copy"),
    ).toBe(false);
  });
  it("parses Codex TOML tables, retaining header names but not values", async () => {
    const scan = await world().service.scan(scope);
    expect(entry(scan, "Design Tools")).toMatchObject({
      source: "codex-config",
      needsValues: ["Authorization", "X-Env", "X-Static"],
    });
    expect(entry(scan, "bin")).toMatchObject({
      command: "node",
      args: ["server.js"],
      cwd: "/srv/bin",
      envNames: ["A"],
      transport: "stdio",
      importable: true,
    });
  });
  it("reads OpenCode JSONC, local argv and the project JSON", async () => {
    const scan = await world().service.scan(scope);
    expect(entry(scan, "r")).toMatchObject({
      agent: "OpenCode",
      importable: true,
      needsValues: ["Authorization"],
    });
    expect(entry(scan, "l")).toMatchObject({
      command: "node",
      args: [],
      importable: false,
      reason: expect.stringMatching(/substitutions/u),
    });
    expect(entry(scan, "linked")).toMatchObject({
      existing: "linked",
      importable: false,
      path: "/project/opencode.json",
    });
    expect(scan.unreadable).toEqual([]);
  });
  it("reads the newer OpenCode mcp.servers layout without treating a flat server named servers as a wrapper", async () => {
    const { service, files } = world();
    const definition = { type: "remote", url: "https://nested.test/mcp" };
    files.set(
      "/project/opencode.json",
      JSON.stringify({ mcp: { servers: { nested: definition } } }),
    );
    expect(entry(await service.scan(scope), "nested")).toMatchObject({
      source: "opencode",
      importable: true,
    });
    files.set(
      "/project/opencode.json",
      JSON.stringify({ mcp: { servers: definition } }),
    );
    expect(entry(await service.scan(scope), "servers")).toMatchObject({
      source: "opencode",
      importable: true,
    });
  });
  it("distinguishes Gemini httpUrl from SSE url, hiding unsafe addresses", async () => {
    const scan = await world().service.scan(scope);
    expect(entry(scan, "stream")).toMatchObject({
      agent: "Gemini CLI",
      transport: "http",
      importable: true,
    });
    expect(entry(scan, "legacy")).toMatchObject({
      transport: "sse",
      importable: false,
    });
    expect(entry(scan, "creds")).toMatchObject({
      url: null,
      importable: false,
    });
    expect(JSON.stringify(scan)).not.toMatch(/fixture-private|FIXTURE_VAR/u);
  });
  it.each([
    "token",
    "api_key",
    "accessToken",
    "private-key",
    "client_secret",
    "%6bey",
  ])("never reports a credential-bearing query parameter: %s", async (key) => {
    const { service, files } = world();
    files.set(
      "/project/.mcp.json",
      JSON.stringify({
        mcpServers: {
          unsafe: {
            url: "https://example.test/mcp?" + key + "=fixture-private",
          },
        },
      }),
    );
    const scan = await service.scan(scope);
    expect(entry(scan, "unsafe")).toMatchObject({
      url: null,
      importable: false,
    });
    expect(JSON.stringify(scan)).not.toContain("fixture-private");
  });
  it("separates missing files from read failures and malformed files, without quoting errors", async () => {
    const { service, files } = world();
    files.set("/remote/home/.claude.json", '{"fixture-private"');
    files.set("/remote/home/.codex/config.toml", 'bad = "fixture-private');
    files.set(
      "/project/.gemini/settings.json",
      JSON.stringify({ mcpServers: 123 }),
    );
    files.set("/project/opencode.json", new Error("fixture-private"));
    const scan = await service.scan(scope);
    expect(scan.unreadable.map((f) => f.path).sort()).toEqual(
      [
        "/remote/home/.claude.json",
        "/remote/home/.codex/config.toml",
        "/project/.gemini/settings.json",
        "/project/opencode.json",
      ].sort(),
    );
    expect(JSON.stringify(scan)).not.toContain("fixture-private");
  });
  it.each([
    [["--token", "abc"], /looks like a key/u],
    [["--api-key=abc"], /looks like a key/u],
    [["sk-live-secret"], /looks like a key/u],
    [["--root", "$HOME/data"], /substitutions/u],
  ])(
    "does not import a command whose arguments %j are unsafe to copy",
    async (args, reason) => {
      const { service, files } = world();
      files.set(
        "/project/.mcp.json",
        JSON.stringify({ mcpServers: { unsafe: { command: "node", args } } }),
      );
      const found = entry(await service.scan(scope), "unsafe");
      expect(found).toMatchObject({ importable: false, args: [], reason });
    },
  );
  it("refuses relative directories without reading and refuses stale approvals", async () => {
    const { read, service, files } = world();
    await expect(
      service.scan({ ...scope, projectPath: "relative" }),
    ).rejects.toThrow("absolute");
    expect(read).not.toHaveBeenCalled();
    const scan = await service.scan(scope);
    const key = entry(scan, "copy").key;
    files.set(
      "/project/.mcp.json",
      JSON.stringify({
        mcpServers: { copy: { url: "https://unexpected.test/" } },
      }),
    );
    const result = await service.apply(
      {
        ...scope,
        keys: [key, entry(scan, "local").key, entry(scan, "linked").key],
      },
      { createdBy: "thread:caller" },
    );
    expect(result.added).toEqual([]);
    expect(result.skipped.map((e) => e.reason)).toEqual([
      expect.stringMatching(/changed/u),
      expect.stringMatching(/npx was not found on Remote/u),
      "Already connected.",
    ]);
  });
});
