// do-code: the web app's calls of Do Code's backend that were written against its old REST
// doors (`GET /api/v1/users/me`, `PUT /api/v1/approvals/rules`), made as what they always
// were: operations, by name, through the platform (`thisPage().call`). The door table is
// written from the contracts (scripts/doors.ts); a door's path parameters, its query and its
// body make the operation's input, as Do Code's own server made them.
import { DOORS } from "./doors.generated";
import { NOT_AVAILABLE_YET, NotServed } from "@do-code/client/page";
import { thisPage } from "../page";

export type DoorQuery = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

type Door = { method: string; parts: ReadonlyArray<string>; op: string };
const doors: ReadonlyArray<Door> = DOORS.map(([method, path, op]) => ({
  method,
  parts: path.split("/").filter(Boolean),
  op,
}));

/** A query's text as its value: `true`, `false` and numbers are what they say; the rest text. */
const valueOf = (text: string): unknown =>
  text === "true"
    ? true
    : text === "false"
      ? false
      : /^-?\d+(\.\d+)?$/.test(text)
        ? Number(text)
        : text;

/**
 * The operation a door names, and its input: undefined for a path no operation had. `path` may
 * carry the old `/api/v1` prefix and a query.
 */
export function operationOf(
  method: string,
  path: string,
  options: { readonly query?: DoorQuery; readonly body?: unknown } = {},
): { op: string; input: Record<string, unknown> } | undefined {
  const url = new URL(
    path.replace(/^\/api\/v1(?=\/)/, ""),
    "http://do-code.invalid",
  );
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // A literal segment beats a parameter where two doors could take the same path.
  let found:
    | { op: string; params: Record<string, string>; score: number }
    | undefined;
  for (const door of doors) {
    if (door.method !== method || door.parts.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let score = 0;
    const matches = door.parts.every((part, index) => {
      if (part.startsWith(":")) {
        params[part.slice(1)] = parts[index]!;
        return true;
      }
      score++;
      return part === parts[index];
    });
    if (matches && (found === undefined || score > found.score))
      found = { op: door.op, params, score };
  }
  if (found === undefined) return undefined;
  const input: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) input[key] = valueOf(value);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null) input[key] = value;
  }
  if (typeof options.body === "object" && options.body !== null)
    Object.assign(input, options.body);
  Object.assign(input, found.params);
  return { op: found.op, input };
}

/**
 * A door's call, as its operation: the answer, or what `thisPage().call` rejects with. One the
 * backend does not serve here is not asked for: a page that is all unserved reads that it is,
 * as the page's own refusal says it (`NotServed`). Where the backend is not installed, it is
 * asked, and is not reached.
 */
export async function callDoor<T>(
  method: string,
  path: string,
  options: { readonly query?: DoorQuery; readonly body?: unknown } = {},
): Promise<T> {
  const named = operationOf(method, path, options);
  if (named === undefined)
    throw new Error(`Do Code has no operation for ${method} ${path}.`);
  const page = thisPage();
  if (page.installed && !page.serves(named.op))
    throw new NotServed(named.op, NOT_AVAILABLE_YET);
  return (await page.call(named.op, named.input)) as T;
}
