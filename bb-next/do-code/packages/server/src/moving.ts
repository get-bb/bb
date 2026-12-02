// What a deployment on Cloudflare does while its data is moved to a server that keeps SQLite
// files, and after: it hands its data over through the export door, it can be frozen so that
// nothing changes what is being copied, and once the move is made it passes every request on
// to the new server, so that whatever still dials this address (a daemon paired with it) lands
// where the data now is. None of it is on unless the Worker is given the setting for it.
import { answerExport, d1Query, EXPORT_HEADER, isExportToken } from "@do-code/runtime/cloudflare"
import type { Env } from "./platform.cloudflare.ts"

const DOOR = "/api/export/v1/"
const KINDS = { threads: "THREAD", workspaces: "WORKSPACE", computers: "COMPUTER" } as const

const notFound = () => new Response("Not found", { status: 404 })

/**
 * The export door, at `/api/export/v1/`: the app's database and each object's own, read out to
 * a caller who holds the deployment's secret (`Authorization: Bearer <token>`, the token being
 * `exportToken(DOCODE_AUTH_SECRET)`). To anyone else it is not there.
 *
 *   app/schema                         app/rows?table=&after=&limit=
 *   threads/<name>/schema              threads/<name>/rows?table=&after=&limit=
 *   workspaces/<name>/…                computers/<name>/…
 */
export async function exportDoor(request: Request, env: Env): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(DOOR)) return undefined
  const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null
  if (request.method !== "GET" || !(await isExportToken(env.DOCODE_AUTH_SECRET, given))) {
    return notFound()
  }
  const [kind, ...rest] = url.pathname.slice(DOOR.length).split("/")
  if (kind === "app" && rest.length === 1) return answerExport(url, d1Query(env.DB))
  const binding = KINDS[kind as keyof typeof KINDS]
  if (binding === undefined || rest.length !== 2) return notFound()
  let name: string
  try {
    name = decodeURIComponent(rest[0]!)
  } catch {
    return notFound()
  }
  const namespace = env[binding] as unknown as DurableObjectNamespace
  // Straight to the object, which answers before it loads anything (`createDurableActorClass`).
  return namespace.get(namespace.idFromName(name)).fetch(
    new Request(`http://export/${rest[1]}${url.search}`, {
      headers: { [EXPORT_HEADER]: given! },
    }),
  )
}

/** What a frozen deployment says to everything but the door: come back, not go away. */
export function frozenAnswer(): Response {
  return Response.json(
    {
      error: "Do Code is being moved to a new server. It will be back in a few minutes.",
      code: "frozen",
    },
    // 503, never 401: a daemon takes 401 as its computer having been removed.
    { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } },
  )
}

/**
 * Pass a request on to the server the data was moved to (`DOCODE_FORWARD_TO`, an origin), as it
 * came: its method, path, headers and body, and a socket as a socket. The new server sees the
 * client's own address in the headers Cloudflare adds.
 */
export function forward(request: Request, to: string): Promise<Response> {
  const from = new URL(request.url)
  const target = new URL(from.pathname + from.search, to)
  return fetch(new Request(target, request))
}
