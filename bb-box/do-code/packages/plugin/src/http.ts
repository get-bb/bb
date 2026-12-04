import type { HttpMethod, Op } from "./contract.ts";
import { OpError, type OpErrorCode } from "./kernel.ts";
import { coerce } from "./schema.ts";

/** Where every operation is served: its REST door, and `POST /api/v1/ops/<name>` for all of them. */
export const API_PREFIX = "/api/v1";
export const OPS_PREFIX = `${API_PREFIX}/ops/`;

const STATUS: Record<OpErrorCode, number> = {
  denied: 403,
  forbidden: 403,
  unimplemented: 501,
  invalid_input: 400,
  invalid_output: 500,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
};

const HTTP_CODE: Partial<Record<OpErrorCode, string>> = {
  denied: "denied_by_plugin",
  invalid_input: "invalid_request",
  invalid_output: "internal_error",
};

export interface ErrorBody {
  error: string;
  code: string;
  details?: { plugin?: string; hint?: string };
}

/** An operation's failure as the HTTP door answers it. */
export function errorResponse(error: unknown): Response {
  if (error instanceof OpError) {
    const details = {
      ...(error.plugin === null ? {} : { plugin: error.plugin }),
      ...(error.hint === null ? {} : { hint: error.hint }),
    };
    const body: ErrorBody = {
      error: error.message,
      code: error.reason ?? HTTP_CODE[error.code] ?? error.code,
      ...(Object.keys(details).length === 0 ? {} : { details }),
    };
    return Response.json(body, { status: STATUS[error.code] });
  }
  const message = error instanceof Error ? error.message : String(error);
  return Response.json(
    { error: message, code: "internal_error" } satisfies ErrorBody,
    {
      status: 500,
    },
  );
}

/** The failure an HTTP answer stands for, for a caller that reached an operation over HTTP. */
export async function errorFromResponse(response: Response): Promise<OpError> {
  let body: Partial<ErrorBody> = {};
  try {
    body = (await response.json()) as Partial<ErrorBody>;
  } catch {
    // Not JSON: the status is all there is.
  }
  const byStatus = Object.entries(STATUS).find(
    ([, status]) => status === response.status,
  );
  const byCode = Object.entries(HTTP_CODE).find(
    ([, code]) => code === body.code,
  );
  const known = (Object.keys(STATUS) as OpErrorCode[]).find(
    (code) => code === body.code,
  );
  const code =
    known ?? (byCode?.[0] as OpErrorCode | undefined) ?? byStatus?.[0];
  return new OpError(
    (code as OpErrorCode | undefined) ?? "unavailable",
    body.error ?? `The request failed with status ${response.status}`,
    body.details?.plugin ?? null,
    undefined,
    known === undefined && byCode === undefined ? (body.code ?? null) : null,
    body.details?.hint ?? null,
  );
}

export interface DoorMatch {
  op: Op;
  params: Record<string, string>;
}

type Route = { op: Op; method: HttpMethod; segments: string[]; fixed: number };

/**
 * The REST doors of a set of operations, as one table. A path with a fixed segment wins over
 * one with a parameter in the same place.
 */
export function createDoorTable(ops: readonly Op[]): {
  match(method: string, pathname: string): DoorMatch | null;
  routes(): { op: string; method: HttpMethod; path: string }[];
} {
  const routes: Route[] = [];
  for (const op of ops) {
    const door = op.doors.http;
    if (door === undefined || op.internal) continue;
    const segments = door.path.split("/").filter(Boolean);
    routes.push({
      op,
      method: door.method,
      segments,
      fixed: segments.filter((segment) => !segment.startsWith(":")).length,
    });
  }
  routes.sort((a, b) => b.fixed - a.fixed);
  return {
    match(method, pathname) {
      if (!pathname.startsWith(`${API_PREFIX}/`)) return null;
      const given = pathname
        .slice(API_PREFIX.length)
        .split("/")
        .filter(Boolean);
      for (const route of routes) {
        if (route.method !== method || route.segments.length !== given.length)
          continue;
        const params: Record<string, string> = {};
        const fits = route.segments.every((segment, index) => {
          const value = given[index]!;
          if (!segment.startsWith(":")) return segment === value;
          try {
            params[segment.slice(1)] = decodeURIComponent(value);
          } catch {
            return false;
          }
          return true;
        });
        if (fits) return { op: route.op, params };
      }
      return null;
    },
    routes: () =>
      routes.map(({ op, method, segments }) => ({
        op: op.name,
        method,
        path: `${API_PREFIX}/${segments.join("/")}`,
      })),
  };
}

/** The one input object of a REST call: the path's parameters over the query or the JSON body. */
export async function doorInput(
  op: Op,
  request: Request,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = new URL(request.url);
  if (request.method === "GET" || request.method === "DELETE") {
    const query: Record<string, unknown> = {};
    for (const [key, value] of url.searchParams) query[key] = value;
    // A query can only say things as text.
    return coerce(op.input, { ...query, ...params }) as Record<string, unknown>;
  }
  const text = await request.text();
  if (text.trim() === "") return { ...params };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new OpError("invalid_input", "Request body must be JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new OpError("invalid_input", "Request body must be a JSON object");
  }
  return { ...(body as Record<string, unknown>), ...params };
}

/** How an operation's result is answered at its REST door. */
export function doorResponse(op: Op, result: unknown): Response {
  const door = op.doors.http;
  if ((result === null || result === undefined) && door?.empty === 204) {
    return new Response(null, { status: 204 });
  }
  return Response.json(result === undefined ? { ok: true } : result, {
    status: door?.status ?? 200,
  });
}
