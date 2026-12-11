import { createHash, randomUUID } from "node:crypto";
import type {
  CallToolResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import { APP_MIME_TYPE, appResourceUri } from "../engine/apps.js";
import { appMessageText } from "./bridge.js";
import type { AppToolAnswer, Gateway } from "../engine/gateway.js";
import type { Principal } from "../tokens.js";
import { appUiSchema } from "./store.js";
import type { AppSnapshot, AppSnapshotStore } from "./store.js";

export const APP_BYTES_MAX = 2 * 1024 * 1024;

export class AppNotFoundError extends Error {
  constructor() {
    super("bb has no app with that id");
    this.name = "AppNotFoundError";
  }
}

export interface AppCallContext {
  threadId: string;
  projectId: string;
  callId: string | null;
  signal: AbortSignal;
}

export interface AppCapture {
  settle(result: CallToolResult): Promise<void>;
}

export interface AppsService {
  begin(input: {
    name: string;
    arguments: Record<string, unknown>;
    context: AppCallContext;
  }): AppCapture;
  find(threadId: string, callId: string): AppSnapshot | null;
  callTool(input: {
    appId: string;
    name: string;
    arguments: Record<string, unknown>;
    confirmed: boolean;
    signal: AbortSignal;
  }): Promise<AppToolAnswer>;
  readResource(input: {
    appId: string;
    uri: string;
    signal: AbortSignal;
  }): Promise<ReadResourceResult>;
  sendMessage(input: { appId: string; text: string }): Promise<void>;
  forgetThread(threadId: string): void;
}

interface Page {
  connection: { id: string; slug: string; name: string };
  tool: { name: string; title: string | null };
  resourceUri: string;
  html: string;
  ui: AppSnapshot["ui"];
}

const NO_CAPTURE: AppCapture = { settle: async () => undefined };

function principalOf(threadId: string, projectId: string): Principal {
  return {
    tokenId: `thread:${threadId}`,
    threadId,
    projectId,
    hostId: null,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAppMime(mimeType: string | undefined): boolean {
  return mimeType?.toLowerCase().replaceAll(" ", "") === APP_MIME_TYPE;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

const TOO_LARGE: CallToolResult = {
  content: [
    {
      type: "text",
      text: "bb kept no copy of this result for the app: it is larger than 2 MB.",
    },
  ],
};

export function createAppsService(input: {
  gateway: Pick<Gateway, "describeTool" | "readAppResource" | "callAppTool">;
  store: AppSnapshotStore;
  send(threadId: string, text: string): Promise<void>;
  log(event: string, detail?: Record<string, unknown>): void;
  now?: () => number;
}): AppsService {
  const { gateway, store, log } = input;
  const now = input.now ?? Date.now;

  async function readPage(
    name: string,
    context: AppCallContext,
  ): Promise<Page | null> {
    const described = await gateway.describeTool(name, {
      threadId: context.threadId,
      projectId: context.projectId,
    });
    if (described === null) return null;
    const uri = appResourceUri(described.tool);
    if (uri === null) return null;
    const read = await gateway.readAppResource({
      connectionId: described.connection.id,
      uri,
      principal: principalOf(context.threadId, context.projectId),
      signal: context.signal,
    });
    const content =
      read.contents.find((entry) => entry.uri === uri) ?? read.contents[0];
    if (content === undefined || !isAppMime(content.mimeType)) {
      log("app-page-refused", {
        connection: described.connection.slug,
        uri,
        reason: "not text/html;profile=mcp-app",
      });
      return null;
    }
    const html =
      "text" in content
        ? content.text
        : Buffer.from(content.blob, "base64").toString("utf8");
    if (byteLength(html) > APP_BYTES_MAX) {
      log("app-page-refused", {
        connection: described.connection.slug,
        uri,
        reason: "larger than 2 MB",
      });
      return null;
    }
    const meta = content._meta?.ui;
    const ui = appUiSchema.safeParse(meta ?? {});
    return {
      connection: described.connection,
      tool: {
        name: described.tool.name,
        title: described.tool.title ?? null,
      },
      resourceUri: uri,
      html,
      ui: ui.success ? ui.data : {},
    };
  }

  function owned(appId: string): AppSnapshot {
    const snapshot = store.get(appId);
    if (snapshot === null) throw new AppNotFoundError();
    return snapshot;
  }

  return {
    begin({ name, arguments: args, context }) {
      const { callId } = context;
      if (callId === null) return NO_CAPTURE;
      const page = readPage(name, context).catch((error: unknown) => {
        log("app-page-failed", { tool: name, error: errorText(error) });
        return null;
      });
      return {
        async settle(result) {
          const found = await page;
          if (found === null) return;
          const kept =
            byteLength(JSON.stringify(result)) > APP_BYTES_MAX
              ? TOO_LARGE
              : result;
          const snapshot: AppSnapshot = {
            id: randomUUID(),
            threadId: context.threadId,
            projectId: context.projectId,
            callId,
            ...found,
            digest: createHash("sha256").update(found.html).digest("hex"),
            input: args,
            result: kept,
            createdAt: now(),
          };
          store.put(snapshot);
          log("app-snapshot", {
            appId: snapshot.id,
            threadId: snapshot.threadId,
            connection: snapshot.connection.slug,
            uri: snapshot.resourceUri,
            digest: snapshot.digest,
            csp: snapshot.ui.csp ?? null,
          });
        },
      };
    },
    find: (threadId, callId) => store.find(threadId, callId),
    async callTool({ appId, name, arguments: args, confirmed, signal }) {
      const snapshot = owned(appId);
      const answer = await gateway.callAppTool({
        connectionId: snapshot.connection.id,
        name,
        arguments: args,
        principal: principalOf(snapshot.threadId, snapshot.projectId),
        confirmed,
        signal,
      });
      log("app-tool-call", {
        appId,
        threadId: snapshot.threadId,
        connection: snapshot.connection.slug,
        tool: name,
        confirmed,
        status: answer.status,
      });
      return answer;
    },
    readResource({ appId, uri, signal }) {
      const snapshot = owned(appId);
      return gateway.readAppResource({
        connectionId: snapshot.connection.id,
        uri,
        principal: principalOf(snapshot.threadId, snapshot.projectId),
        signal,
      });
    },
    async sendMessage({ appId, text }) {
      const snapshot = owned(appId);
      await input.send(
        snapshot.threadId,
        appMessageText(snapshot.connection.name, text),
      );
      log("app-message", { appId, threadId: snapshot.threadId });
    },
    forgetThread(threadId) {
      const removed = store.forgetThread(threadId);
      if (removed > 0) log("app-snapshots-forgotten", { threadId, removed });
    },
  };
}
