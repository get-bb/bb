import { z } from "zod";

export const PEER_INTERFACE_VERSION = 1;
const MINIMUM_PEER_INTERFACE_VERSION = 1;
const PEER_INTERFACE_RELEASES: Record<number, string> = { 1: "0.52.0" };
const PEER_METHOD_INTERFACE_VERSIONS: Record<string, number> = {
  ping: 1,
  http: 1,
};
export const PEER_UNKNOWN_METHOD = "unknown_method";
export const PEER_TARGET_TOO_OLD = "target_needs_release";
export const CONNECTION_REVOKED_CLOSE_CODE = 4401;
export const CONNECTION_PROTOCOL_CLOSE_CODE = 4400;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export function peerInterfaceResource(serverId: string): string {
  return `urn:bb:workspace:${encodeURIComponent(serverId)}:peer`;
}

function releaseFor(interfaceVersion: number): string {
  return PEER_INTERFACE_RELEASES[interfaceVersion] ?? "a newer release";
}

function tooOldMessage(remote: PeerHello, needed: number): string {
  return `${remote.label} runs bb ${remote.version}, which is too old for this. Update it to bb ${releaseFor(needed)} or later.`;
}

const helloSchema = z.object({
  t: z.literal("hello"),
  interface: z.number().int(),
  serverId: z.string().min(1),
  label: z.string(),
  version: z.string(),
});

const requestSchema = z.object({
  t: z.literal("req"),
  id: z.number().int(),
  method: z.string().min(1),
  params: z.unknown(),
});

const responseSchema = z.discriminatedUnion("ok", [
  z.object({
    t: z.literal("res"),
    id: z.number().int(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    t: z.literal("res"),
    id: z.number().int(),
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

const noteSchema = z.object({
  t: z.literal("note"),
  method: z.string().min(1),
  params: z.unknown(),
});

const frameSchema = z.union([
  helloSchema,
  requestSchema,
  responseSchema,
  noteSchema,
]);

export type PeerHello = z.infer<typeof helloSchema>;
type Frame = z.infer<typeof frameSchema>;

export class PeerRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface PeerTransport {
  send(text: string): void;
}

export interface PeerHandlers {
  onHello(hello: PeerHello): void;
  onRequest(method: string, params: unknown): Promise<unknown>;
  onNote(method: string, params: unknown): void;
  onProtocolError(message: string): void;
}

export interface ConnectionPeer {
  hello(hello: Omit<PeerHello, "t" | "interface">): void;
  request(
    method: string,
    params: unknown,
    timeoutMs?: number,
  ): Promise<unknown>;
  notify(method: string, params: unknown): void;
  receive(raw: string): void;
  close(reason: string): void;
}

export const httpRequestParamsSchema = z
  .object({
    method: z.string().min(1),
    path: z.string().startsWith("/"),
    query: z.string(),
    headers: z.record(z.string(), z.string()),
    bodyBase64: z.string().nullable(),
  })
  .strict();
export type HttpRequestParams = z.infer<typeof httpRequestParamsSchema>;

export const httpResponseResultSchema = z
  .object({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),
    bodyBase64: z.string(),
  })
  .strict();
export type HttpResponseResult = z.infer<typeof httpResponseResultSchema>;

export function createConnectionPeer(
  transport: PeerTransport,
  handlers: PeerHandlers,
): ConnectionPeer {
  let nextId = 1;
  let closedReason: string | null = null;
  let remote: PeerHello | null = null;
  const pending = new Map<
    number,
    {
      method: string;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  const send = (frame: Frame): void => {
    if (closedReason !== null) return;
    transport.send(JSON.stringify(frame));
  };

  const answer = async (id: number, method: string, params: unknown) => {
    try {
      if (!(method in PEER_METHOD_INTERFACE_VERSIONS)) {
        throw new PeerRequestError(
          PEER_UNKNOWN_METHOD,
          `This workspace (peer interface ${PEER_INTERFACE_VERSION}) does not know ${method}`,
        );
      }
      const result = await handlers.onRequest(method, params);
      send({ t: "res", id, ok: true, result });
    } catch (error) {
      send({
        t: "res",
        id,
        ok: false,
        error:
          error instanceof PeerRequestError
            ? { code: error.code, message: error.message }
            : {
                code: "internal_error",
                message: error instanceof Error ? error.message : String(error),
              },
      });
    }
  };

  return {
    hello(hello) {
      send({ t: "hello", interface: PEER_INTERFACE_VERSION, ...hello });
    },

    request(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
      if (closedReason !== null) {
        return Promise.reject(
          new PeerRequestError("connection_closed", closedReason),
        );
      }
      const needed = PEER_METHOD_INTERFACE_VERSIONS[method];
      if (needed === undefined) {
        return Promise.reject(
          new PeerRequestError(
            PEER_UNKNOWN_METHOD,
            `bb does not define the peer method ${method}`,
          ),
        );
      }
      if (remote !== null && remote.interface < needed) {
        return Promise.reject(
          new PeerRequestError(
            PEER_TARGET_TOO_OLD,
            tooOldMessage(remote, needed),
          ),
        );
      }
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new PeerRequestError(
              "request_timeout",
              `The connected workspace did not answer ${method} within ${Math.round(timeoutMs / 1000)}s`,
            ),
          );
        }, timeoutMs);
        timer.unref();
        pending.set(id, { method, resolve, reject, timer });
        send({ t: "req", id, method, params });
      });
    },

    notify(method, params) {
      send({ t: "note", method, params });
    },

    receive(raw) {
      let parsed: Frame;
      try {
        const result = frameSchema.safeParse(JSON.parse(raw));
        if (!result.success) {
          handlers.onProtocolError("unrecognized frame");
          return;
        }
        parsed = result.data;
      } catch {
        handlers.onProtocolError("frame is not JSON");
        return;
      }
      switch (parsed.t) {
        case "hello":
          if (parsed.interface < MINIMUM_PEER_INTERFACE_VERSION) {
            handlers.onProtocolError(
              tooOldMessage(parsed, MINIMUM_PEER_INTERFACE_VERSION),
            );
            return;
          }
          remote = parsed;
          handlers.onHello(parsed);
          return;
        case "req":
          void answer(parsed.id, parsed.method, parsed.params);
          return;
        case "res": {
          const waiter = pending.get(parsed.id);
          if (waiter === undefined) return;
          pending.delete(parsed.id);
          clearTimeout(waiter.timer);
          if (parsed.ok) waiter.resolve(parsed.result);
          else if (
            parsed.error.code === PEER_UNKNOWN_METHOD &&
            remote !== null &&
            waiter.method in PEER_METHOD_INTERFACE_VERSIONS
          )
            waiter.reject(
              new PeerRequestError(
                PEER_TARGET_TOO_OLD,
                tooOldMessage(
                  remote,
                  PEER_METHOD_INTERFACE_VERSIONS[waiter.method] ??
                    PEER_INTERFACE_VERSION,
                ),
              ),
            );
          else
            waiter.reject(
              new PeerRequestError(parsed.error.code, parsed.error.message),
            );
          return;
        }
        case "note":
          handlers.onNote(parsed.method, parsed.params);
          return;
      }
    },

    close(reason) {
      if (closedReason !== null) return;
      closedReason = reason;
      for (const [id, waiter] of pending) {
        pending.delete(id);
        clearTimeout(waiter.timer);
        waiter.reject(new PeerRequestError("connection_closed", reason));
      }
    },
  };
}
