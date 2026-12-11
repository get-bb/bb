import { z } from "zod";

export const HEADER_MISMATCH = -32020;

const PARAM_HEADER_PREFIX = "Mcp-Param-";
const SENTINEL_PREFIX = "=?base64?";
const SENTINEL_SUFFIX = "?=";
const CANONICAL_BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const CANONICAL_DECIMAL = /^-?\d+(\.\d+)?$/u;
const HEADER_TYPES = new Set(["string", "integer", "number", "boolean"]);

export interface HeaderDeclaration {
  path: string[];
  header: string;
  type: string;
}

export interface ParamHeaderMismatch {
  cell:
    | "param-header-missing"
    | "param-header-invalid-encoding"
    | "param-header-mismatch";
  header: string;
  body: string;
}

const toolCallSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  params: z.looseObject({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function headerDeclarations(schema: unknown): HeaderDeclaration[] {
  const found: HeaderDeclaration[] = [];
  const visit = (node: unknown, path: string[]): void => {
    if (!isRecord(node)) return;
    const header = node["x-mcp-header"];
    const type = node.type;
    if (
      path.length > 0 &&
      typeof header === "string" &&
      header !== "" &&
      typeof type === "string" &&
      HEADER_TYPES.has(type)
    ) {
      found.push({ path, header, type });
    }
    if (isRecord(node.properties)) {
      for (const [key, child] of Object.entries(node.properties)) {
        visit(child, [...path, key]);
      }
    }
  };
  visit(schema, []);
  return found;
}

export function decodeParamHeader(value: string): string | undefined {
  if (
    value.length < SENTINEL_PREFIX.length + SENTINEL_SUFFIX.length ||
    !value.startsWith(SENTINEL_PREFIX) ||
    !value.endsWith(SENTINEL_SUFFIX)
  ) {
    return value;
  }
  const encoded = value.slice(
    SENTINEL_PREFIX.length,
    value.length - SENTINEL_SUFFIX.length,
  );
  if (!CANONICAL_BASE64.test(encoded)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(encoded, "base64"),
    );
  } catch {
    return undefined;
  }
}

function headerText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return undefined;
  return String(value);
}

function valueAt(root: unknown, path: string[]): unknown {
  let node = root;
  for (const key of path) {
    if (!isRecord(node)) return undefined;
    node = node[key];
  }
  return node;
}

export function paramHeaderMismatch(
  schema: unknown,
  args: Record<string, unknown> | undefined,
  headers: Headers,
): ParamHeaderMismatch | null {
  for (const declaration of headerDeclarations(schema)) {
    const header = PARAM_HEADER_PREFIX + declaration.header;
    const raw = valueAt(args, declaration.path);
    if (raw === undefined || raw === null) continue;
    const expected = headerText(raw);
    if (expected === undefined) continue;
    const name = declaration.path.join(".");
    const sent = headers.get(header);
    if (sent === null) {
      return {
        cell: "param-header-missing",
        header,
        body: `the body carries ${name}=${JSON.stringify(raw)} but the ${header} header is absent`,
      };
    }
    const decoded = decodeParamHeader(sent);
    if (decoded === undefined) {
      return {
        cell: "param-header-invalid-encoding",
        header,
        body: `the ${header} header carries an invalid Base64 sentinel value`,
      };
    }
    const numeric =
      (declaration.type === "integer" || declaration.type === "number") &&
      typeof raw === "number" &&
      CANONICAL_DECIMAL.test(decoded);
    if (numeric ? Number(decoded) !== raw : decoded !== expected) {
      return {
        cell: "param-header-mismatch",
        header,
        body: `the ${header} header decodes to ${JSON.stringify(decoded)} but the body carries ${name}=${JSON.stringify(raw)}`,
      };
    }
  }
  return null;
}

export function toolCallOf(
  body: unknown,
): z.infer<typeof toolCallSchema> | null {
  const call = toolCallSchema.safeParse(body);
  return call.success ? call.data : null;
}

export function paramHeaderRejection(
  id: string | number | undefined,
  mismatch: ParamHeaderMismatch,
): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code: HEADER_MISMATCH,
        message: `Bad Request: the request headers and body disagree: ${mismatch.body}`,
        data: { mismatch: { header: mismatch.header, body: mismatch.body } },
      },
    },
    { status: 400 },
  );
}
