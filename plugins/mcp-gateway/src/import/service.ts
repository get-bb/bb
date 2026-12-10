import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import { ConnectionError } from "../connections.js";
import type { ConnectionOrigin, NewConnection } from "../connections.js";
import type { Connection } from "../service.js";
import { claudeUser, claudeProject } from "./claude.js";
import { codex } from "./codex.js";
import { importScanInputSchema, importApplyInputSchema } from "./contract.js";
import type {
  ImportService,
  FoundServer,
  ImportSource,
  ImportApplied,
} from "./contract.js";
import { gemini } from "./gemini.js";
import { opencode } from "./opencode.js";
import type { ParsedFile } from "./parse.js";

interface ImportDependencies {
  host(hostId: string): Promise<{ name: string; home: string }>;
  read(args: {
    hostId: string;
    path: string;
    rootPath: string;
  }): Promise<string | null>;
  existing(url: string): string | null;
  add(
    input: NewConnection,
    origin: ConnectionOrigin,
    needsValues: string[],
  ): Connection;
  addCommand(
    input: {
      name: string;
      hostId: string;
      command: string;
      args: string[];
      cwd: string | null;
      env: string[];
      homeProjectId: string | null;
      enabled: boolean;
    },
    origin: ConnectionOrigin,
  ): Promise<Connection>;
}

const agents: Record<ImportSource, string> = {
  "claude-user": "Claude Code",
  "claude-project": "Claude Code",
  "mcp-json": "Claude Code",
  "codex-config": "Codex",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
};

export function createImportService(deps: ImportDependencies): ImportService {
  const scan: ImportService["scan"] = async (raw) => {
    const { hostId, projectPath: requested } = importScanInputSchema.parse(raw);
    const { name: hostName, home } = await deps.host(hostId);
    const paths = posix.isAbsolute(home) ? posix : win32;
    if (
      !paths.isAbsolute(home) ||
      (requested !== null && !paths.isAbsolute(requested))
    )
      throw new ConnectionError(
        "invalid",
        "Use an absolute directory on the selected machine.",
      );
    const projectPath =
      requested === null ? null : paths.resolve(home, requested);
    const found: FoundServer[] = [];
    const unreadable: { path: string; error: string }[] = [];
    const files = new Map<
      string,
      { rootPath: string; parse(text: string): ParsedFile }
    >();
    const file = (
      rootPath: string,
      relative: string,
      parse: (text: string) => ParsedFile,
    ): void => {
      files.set(paths.join(rootPath, relative), { rootPath, parse });
    };
    file(home, ".claude.json", (text) => claudeUser(text, projectPath));
    file(home, ".codex/config.toml", codex);
    for (const ext of ["json", "jsonc"])
      file(home, ".config/opencode/opencode." + ext, opencode);
    file(home, ".gemini/settings.json", gemini);
    if (projectPath !== null) {
      file(projectPath, ".mcp.json", claudeProject);
      for (const ext of ["json", "jsonc"])
        file(projectPath, "opencode." + ext, opencode);
      file(projectPath, ".gemini/settings.json", gemini);
    }
    for (const [path, { parse, rootPath }] of files) {
      let text: string | null;
      try {
        text = await deps.read({ hostId, path, rootPath });
      } catch {
        unreadable.push({
          path,
          error: "Could not read this configuration as text.",
        });
        continue;
      }
      if (text === null) continue;
      let parsed: ParsedFile;
      try {
        parsed = parse(text);
      } catch {
        unreadable.push({ path, error: "Malformed configuration." });
        continue;
      }
      if (parsed.malformed)
        unreadable.push({
          path,
          error: "One or more server definitions are malformed.",
        });
      for (const entry of parsed.entries) {
        const existing = entry.url === null ? null : deps.existing(entry.url);
        const key =
          "imp_" +
          createHash("sha256")
            .update(JSON.stringify([hostId, projectPath, path, entry]))
            .digest("base64url");
        found.push({
          ...entry,
          key,
          path,
          agent: agents[entry.source],
          needsValues:
            entry.transport === "stdio" ? entry.envNames : entry.headerNames,
          importable: entry.reason === null && existing === null,
          reason:
            entry.reason ?? (existing === null ? null : "Already connected."),
          existing,
        });
      }
    }
    return { hostId, hostName, projectPath, found, unreadable };
  };
  return {
    scan,
    async apply(raw, { createdBy }) {
      const { hostId, projectPath, keys, homeProjectId, enabled } =
        importApplyInputSchema.parse(raw);
      const { found } = await scan({ hostId, projectPath });
      const byKey = new Map(found.map((entry) => [entry.key, entry]));
      const result: ImportApplied = { added: [], skipped: [] };
      for (const key of new Set(keys)) {
        const entry = byKey.get(key);
        if (
          entry?.importable &&
          entry.transport === "stdio" &&
          entry.command !== null
        ) {
          try {
            const connection = await deps.addCommand(
              {
                name: entry.name,
                hostId,
                command: entry.command,
                args: entry.args,
                cwd: entry.cwd,
                env: entry.envNames,
                homeProjectId,
                enabled,
              },
              {
                createdBy,
                importedFrom: {
                  hostId,
                  agent: entry.agent,
                  path: entry.path,
                  name: entry.name,
                },
              },
            );
            result.added.push({ connection, needsValues: entry.envNames });
          } catch (error) {
            result.skipped.push({
              key,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
          continue;
        }
        if (
          !entry ||
          !entry.importable ||
          entry.url === null ||
          deps.existing(entry.url) !== null
        ) {
          result.skipped.push({
            key,
            reason: !entry
              ? "The definition changed or is no longer available."
              : (entry.reason ?? "Already connected."),
          });
          continue;
        }
        const { url, name, agent, path, needsValues } = entry;
        const connection = deps.add(
          { url, name, homeProjectId, enabled },
          { createdBy, importedFrom: { hostId, agent, path, name } },
          needsValues,
        );
        result.added.push({ connection, needsValues });
      }
      return result;
    },
  };
}
