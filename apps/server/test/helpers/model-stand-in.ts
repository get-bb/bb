import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface ModelStandInRequest {
  auth: string | null;
  body: {
    model?: string;
    system?: unknown;
    thinking?: unknown;
    tools?: { name: string; input_schema?: { required?: string[] } }[];
    messages?: { role: string; content: unknown }[];
  };
}

export interface ModelStandIn {
  readonly url: string;
  readonly requests: ModelStandInRequest[];
  readonly validKeys: Set<string>;
  refreshes: number;
  tokenLifetimeSeconds: number;
  refreshDelayMs: number;
  issueCode(): string;
  approveDevice(userCode: string): void;
  revokeAccess(): void;
  revokeRefresh(): void;
  secrets(): string[];
  close(): Promise<void>;
}

interface Block {
  type?: string;
  text?: string;
  content?: unknown;
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return (content as Block[])
    .map((block) =>
      block.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("");
}

function toolResults(content: unknown): string[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return (content as Block[])
    .filter((block) => block.type === "tool_result")
    .map((block) => textOf(block.content));
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      done(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", fail);
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function page(response: ServerResponse, body: string): void {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(
    `<!doctype html><meta charset="utf-8"><title>Stand-in sign-in</title><body style="font-family:sans-serif;margin:3rem">${body}</body>`,
  );
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

interface Planned {
  thinking: string | null;
  fallbackAfter?: string;
  text: string;
  tool: { name: string; input: unknown } | null;
  delayMs: number;
}

const LONG = 400;
const SHOWN = 60;

function shortened(said: string): string {
  return said.length > LONG
    ? `${said.slice(0, SHOWN)} (and ${said.length - SHOWN} more characters)`
    : said;
}

function sizeInTokens(value: unknown): number {
  return Math.ceil((JSON.stringify(value ?? "").length || 0) / 4);
}

function plan(body: ModelStandInRequest["body"]): Planned {
  const messages = body.messages ?? [];
  let lastSaid = -1;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message?.role === "user" && toolResults(message.content).length === 0) {
      lastSaid = at;
      break;
    }
  }
  const said = textOf(messages[lastSaid]?.content).trim();
  const results = messages
    .slice(lastSaid + 1)
    .flatMap((message) =>
      message.role === "user" ? toolResults(message.content) : [],
    );
  const tools: { name: string; input: unknown }[] = [];
  for (const line of said.split("\n")) {
    const match = /^\/tool\s+([\w-]+)\s+(\{.*\})\s*$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      tools.push({ name: match[1], input: JSON.parse(match[2]) });
    }
  }
  const next = tools[results.length];
  if (next !== undefined) {
    return {
      thinking: null,
      text: `Calling ${next.name}.`,
      tool: next,
      delayMs: 0,
    };
  }
  if (tools.length > 0) {
    return {
      thinking: null,
      text: `The tool returned:\n\n${results.at(-1) ?? ""}`,
      tool: null,
      delayMs: 0,
    };
  }
  const fallback = /^\/fallback\s+([\s\S]+)$/u.exec(said);
  if (fallback?.[1] !== undefined) {
    return {
      thinking: null,
      fallbackAfter: "This part came before the fallback. ",
      text: `stand-in after the fallback: ${fallback[1].trim()}`,
      tool: null,
      delayMs: 0,
    };
  }
  const slow = /^\/slow\s+(\d+)\s+([\s\S]+)$/u.exec(said);
  if (slow?.[1] !== undefined && slow[2] !== undefined) {
    return {
      thinking: null,
      text: `stand-in: ${slow[2].trim()}`,
      tool: null,
      delayMs: Number(slow[1]),
    };
  }
  return {
    thinking:
      body.thinking === undefined ||
      (body.thinking as { type?: string }).type === "disabled"
        ? null
        : `Thinking about: ${shortened(said)}`,
    text: `stand-in (${body.model ?? "?"}): ${shortened(said)}`,
    tool: null,
    delayMs: 0,
  };
}

export async function startModelStandIn(
  options: { port?: number; host?: string; publicUrl?: string } = {},
): Promise<ModelStandIn> {
  const codes = new Set<string>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const issued: string[] = [];
  const devices = new Map<
    string,
    { userCode: string; approved: boolean; done: boolean }
  >();
  let refreshRevoked = false;
  let url = "";

  const standIn: ModelStandIn = {
    get url() {
      return url;
    },
    requests: [],
    validKeys: new Set(),
    refreshes: 0,
    tokenLifetimeSeconds: 3_600,
    refreshDelayMs: 0,
    issueCode() {
      const code = `standin-code-${randomUUID()}`;
      codes.add(code);
      issued.push(code);
      return code;
    },
    approveDevice(userCode) {
      for (const device of devices.values()) {
        if (device.userCode === userCode) {
          device.approved = true;
        }
      }
    },
    revokeAccess() {
      access.clear();
    },
    revokeRefresh() {
      refreshRevoked = true;
    },
    secrets() {
      return [...issued, ...standIn.validKeys];
    },
    close() {
      return new Promise((done) => {
        server.closeAllConnections();
        server.close(() => {
          done();
        });
      });
    },
  };

  function tokens(): Record<string, unknown> {
    const accessToken = `standin-access-${randomUUID()}`;
    const refreshToken = `standin-refresh-${randomUUID()}`;
    access.add(accessToken);
    refresh.add(refreshToken);
    issued.push(accessToken, refreshToken);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: standIn.tokenLifetimeSeconds,
    };
  }

  async function messages(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const bearer = request.headers.authorization;
    const auth =
      (request.headers["x-api-key"] as string | undefined) ??
      (bearer?.startsWith("Bearer ") === true ? bearer.slice(7) : null) ??
      null;
    const body = JSON.parse(
      await readBody(request),
    ) as ModelStandInRequest["body"];
    standIn.requests.push({ auth, body });
    if (auth === null || !(standIn.validKeys.has(auth) || access.has(auth))) {
      json(response, 401, {
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      });
      return;
    }
    const planned = plan(body);
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    const send = (event: string, data: Record<string, unknown>): void => {
      response.write(
        `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`,
      );
    };
    send("message_start", {
      message: {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: sizeInTokens([body.system, body.messages]),
          output_tokens: 1,
        },
      },
    });
    let index = 0;
    if (planned.thinking !== null) {
      send("content_block_start", {
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      });
      send("content_block_delta", {
        index,
        delta: { type: "thinking_delta", thinking: planned.thinking },
      });
      send("content_block_delta", {
        index,
        delta: { type: "signature_delta", signature: "standin-signature" },
      });
      send("content_block_stop", { index });
      index += 1;
    }
    if (planned.fallbackAfter !== undefined) {
      send("content_block_start", {
        index,
        content_block: { type: "text", text: "" },
      });
      send("content_block_delta", {
        index,
        delta: { type: "text_delta", text: planned.fallbackAfter },
      });
      send("content_block_stop", { index });
      index += 1;
      send("content_block_start", {
        index,
        content_block: { type: "fallback", to: { model: "standin-small" } },
      });
      index += 1;
    }
    send("content_block_start", {
      index,
      content_block: { type: "text", text: "" },
    });
    for (const word of planned.text.split(/(?<= )/u)) {
      if (planned.delayMs > 0) {
        await pause(planned.delayMs);
      }
      send("content_block_delta", {
        index,
        delta: { type: "text_delta", text: word },
      });
    }
    send("content_block_stop", { index });
    index += 1;
    if (planned.tool !== null) {
      send("content_block_start", {
        index,
        content_block: {
          type: "tool_use",
          id: `toolu_${randomUUID().replaceAll("-", "")}`,
          name: planned.tool.name,
          input: {},
        },
      });
      send("content_block_delta", {
        index,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify(planned.tool.input),
        },
      });
      send("content_block_stop", { index });
    }
    send("message_delta", {
      delta: {
        stop_reason: planned.tool === null ? "end_turn" : "tool_use",
        stop_sequence: null,
      },
      usage: { output_tokens: sizeInTokens(planned.text) },
    });
    send("message_stop", {});
    response.end();
  }

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const target = new URL(request.url ?? "/", "http://stand-in");
    const path = target.pathname;
    if (request.method === "GET" && path === "/oauth/authorize") {
      page(
        response,
        `<h1>Stand-in sign-in</h1><p>This is a pretend provider. Your code:</p><pre id="code" style="font-size:1.4rem">${standIn.issueCode()}</pre><p>Copy it and paste it back in bb.</p>`,
      );
      return;
    }
    if (request.method === "GET" && path === "/oauth/device") {
      const userCode = target.searchParams.get("user_code") ?? "";
      if (target.searchParams.get("approve") === "1") {
        standIn.approveDevice(userCode);
        page(response, `<h1>Approved</h1><p>Go back to bb.</p>`);
        return;
      }
      page(
        response,
        `<h1>Stand-in device sign-in</h1><form><p>Code: <input name="user_code" value="${userCode.replace(/[^A-Z0-9-]/gu, "")}"></p><input type="hidden" name="approve" value="1"><button id="approve">Approve</button></form>`,
      );
      return;
    }
    if (request.method !== "POST") {
      json(response, 404, { error: "not_found" });
      return;
    }
    if (path.endsWith("/v1/messages")) {
      await messages(request, response);
      return;
    }
    const body = JSON.parse((await readBody(request)) || "{}") as Record<
      string,
      string
    >;
    if (path === "/oauth/token") {
      if (body.grant_type === "authorization_code") {
        if (body.code === undefined || !codes.delete(body.code)) {
          json(response, 400, { error: "invalid_grant" });
          return;
        }
        json(response, 200, tokens());
        return;
      }
      if (body.grant_type === "refresh_token") {
        standIn.refreshes += 1;
        if (standIn.refreshDelayMs > 0) {
          await pause(standIn.refreshDelayMs);
        }
        if (
          refreshRevoked ||
          body.refresh_token === undefined ||
          !refresh.delete(body.refresh_token)
        ) {
          json(response, 400, { error: "invalid_grant" });
          return;
        }
        json(response, 200, tokens());
        return;
      }
      json(response, 400, { error: "unsupported_grant_type" });
      return;
    }
    if (path === "/oauth/device/code") {
      const deviceCode = `standin-device-${randomUUID()}`;
      const userCode = randomUUID().slice(0, 8).toUpperCase();
      devices.set(deviceCode, { userCode, approved: false, done: false });
      issued.push(deviceCode);
      json(response, 200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${url}/oauth/device?user_code=${userCode}`,
        interval: 0.2,
        expires_in: 600,
      });
      return;
    }
    if (path === "/oauth/device/token") {
      const device = devices.get(body.device_code ?? "");
      if (device === undefined || device.done) {
        json(response, 400, { error: "invalid_grant" });
        return;
      }
      if (!device.approved) {
        json(response, 428, { error: "authorization_pending" });
        return;
      }
      device.done = true;
      json(response, 200, tokens());
      return;
    }
    json(response, 404, { error: "not_found" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) {
        json(response, 500, { error: String(error) });
      } else {
        response.end();
      }
    });
  });
  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((done) => {
    server.listen(options.port ?? 0, host, done);
  });
  url =
    options.publicUrl ??
    `http://${host}:${(server.address() as AddressInfo).port}`;
  return standIn;
}
