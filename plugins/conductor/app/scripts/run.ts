import { toast } from "sonner";
import type {
  Environments,
  Files,
  Navigate,
  Terminals,
  Threads,
} from "@get-bb/plugin";
import type { AppContext } from "@get-bb/plugin/app";
import {
  parseSettingsFile,
  SETTINGS_FILES,
  type WorkspaceScripts,
} from "./settings.js";

type Context = Pick<
  AppContext<
    readonly [
      typeof Environments,
      typeof Files,
      typeof Navigate,
      typeof Terminals,
      typeof Threads,
    ]
  >,
  "environments" | "files" | "navigate" | "terminals" | "threads"
>;

const RUN_TERMINAL_TITLE = "Run";

function decodeContent(content: string, encoding: "base64" | "utf8"): string {
  if (encoding === "utf8") return content;
  const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

async function readWorkspaceScripts(
  files: Context["files"],
  hostId: string,
  workspacePath: string,
): Promise<WorkspaceScripts | null> {
  for (const file of SETTINGS_FILES) {
    try {
      const result = await files.onHost(hostId).read({
        rootPath: workspacePath,
        path: `${workspacePath}/${file}`,
      });
      const scripts = parseSettingsFile(
        file,
        decodeContent(result.content, result.contentEncoding),
      );
      if (scripts.run !== null) return scripts;
    } catch {
      continue;
    }
  }
  return null;
}

export async function runWorkspaceScript(
  { environments, files, navigate, terminals, threads }: Context,
  threadId: string,
  workspaceThreadIds: readonly string[] = [threadId],
): Promise<void> {
  const thread = await threads.get(threadId);
  if (thread.environmentId === null) {
    toast.error("This thread has no workspace to run in.");
    return;
  }
  const environment = await environments.get(thread.environmentId);
  if (environment.path === null) {
    toast.error("This workspace has no checkout to run in.");
    return;
  }
  const scripts = await readWorkspaceScripts(
    files,
    environment.hostId,
    environment.path,
  );
  if (scripts === null || scripts.run === null) {
    toast.error(
      'No run script. Add [scripts] run = "…" to .conductor/settings.toml.',
    );
    return;
  }
  if (scripts.runMode === "nonconcurrent") {
    const lists = await Promise.all([
      terminals.list({
        scope: { kind: "environment", environmentId: environment.id },
      }),
      ...[...new Set([threadId, ...workspaceThreadIds])].map((id) =>
        terminals.list({ scope: { kind: "thread", threadId: id } }),
      ),
    ]);
    const sessions = lists.flatMap((list) => list.sessions);
    await Promise.all(
      sessions
        .filter(
          (session) =>
            session.title === RUN_TERMINAL_TITLE &&
            session.status === "running",
        )
        .map((session) =>
          terminals.close(session.id, { mode: "force" }).catch(() => undefined),
        ),
    );
  }
  const terminal = await terminals.create({
    scope: { kind: "thread", threadId },
    cols: 120,
    rows: 32,
    title: RUN_TERMINAL_TITLE,
    start: { mode: "shell" },
  });
  await navigate.openTerminal({
    terminalId: terminal.id,
  });
  await terminals.input(terminal.id, {
    dataBase64: encodeBase64(`${scripts.run}\n`),
  });
}
