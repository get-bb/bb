// The export door: a SQLite database (a Durable Object's own, or D1) read out over HTTP, a page
// at a time, as its schema and its rows. It is how the data of a deployment on Cloudflare is
// copied to one that keeps SQLite files. It only reads: nothing here writes, and an object that
// was never used is not made by being asked.
//
// It answers only a caller who holds the deployment's own secret (`DOCODE_AUTH_SECRET`): the
// token is an HMAC of a fixed sentence under it. Whoever has that secret can already mint a
// session for anyone, so the door gives away nothing the secret did not.

/** The header a Durable Object is asked for its export with. Its value is the token. */
export const EXPORT_HEADER = "x-docode-export"
const EXPORT_PURPOSE = "do-code export door v1"
/** A page ends at this many rows, or when what it holds passes this size. */
const MAX_ROWS = 1_000
const MAX_PAGE_BYTES = 2 * 1024 * 1024

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("")

/** The token that opens the door of a deployment whose secret is `secret`. */
export async function exportToken(secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(EXPORT_PURPOSE)))
}

/** Whether `given` is the token, compared without saying where it first differs. */
export async function isExportToken(
  secret: string | undefined,
  given: string | null,
): Promise<boolean> {
  if (secret === undefined || secret === "" || given === null) return false
  const wanted = await exportToken(secret)
  if (given.length !== wanted.length) return false
  let different = 0
  for (let index = 0; index < wanted.length; index++) {
    different |= wanted.charCodeAt(index) ^ given.charCodeAt(index)
  }
  return different === 0
}

/** Run one read and give back its columns and its rows, each row an array in column order. */
export type ExportQuery = (
  sql: string,
  ...params: (string | number)[]
) => Promise<{ columns: string[]; rows: unknown[][] }>

export const durableObjectQuery =
  (sql: SqlStorage): ExportQuery =>
  async (query, ...params) => {
    const cursor = sql.exec(query, ...params)
    return { columns: [...cursor.columnNames], rows: [...cursor.raw()] as unknown[][] }
  }

export const d1Query =
  (database: D1Database): ExportQuery =>
  async (query, ...params) => {
    const [columns, ...rows] = await database
      .prepare(query)
      .bind(...params)
      .raw({ columnNames: true })
    return { columns: (columns ?? []) as string[], rows: rows as unknown[][] }
  }

export type ExportedSchema = {
  /** Tables, indexes, triggers and views, in the order they were made. */
  objects: { type: string; name: string; table: string; sql: string | null }[]
  /** How many rows each table has, for whoever copies them to check what arrived. */
  counts: Record<string, number>
}

export type ExportedRows = {
  columns: string[]
  /** Each row as `[rowid, ...values]`. A blob is `{ $bytes: <base64> }`. */
  rows: unknown[][]
  /** The rowid to ask after for the next page, or null at the end. */
  next: number | null
}

/** What the platform keeps in a database for itself, which is not the deployment's data. */
const OWN =
  "name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE 'd1\\_%' ESCAPE '\\'"

export async function exportSchema(query: ExportQuery): Promise<ExportedSchema> {
  const { rows } = await query(
    `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE ${OWN} ORDER BY rowid`,
  )
  const objects = rows.map(([type, name, table, sql]) => ({
    type: String(type),
    name: String(name),
    table: String(table),
    sql: sql === null ? null : String(sql),
  }))
  const counts: Record<string, number> = {}
  for (const object of objects) {
    if (object.type !== "table") continue
    const counted = await query(`SELECT count(*) FROM "${object.name.replaceAll('"', '""')}"`)
    counts[object.name] = Number(counted.rows[0]?.[0] ?? 0)
  }
  return { objects, counts }
}

const wire = (value: unknown): unknown => {
  if (value instanceof ArrayBuffer) return { $bytes: base64(new Uint8Array(value)) }
  if (ArrayBuffer.isView(value)) {
    return { $bytes: base64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) }
  }
  return value
}

function base64(bytes: Uint8Array): string {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(binary)
}

export async function exportRows(
  query: ExportQuery,
  table: string,
  after: number,
  limit: number,
): Promise<ExportedRows | undefined> {
  // Only a table that is there, by its own name: the name goes into the statement.
  const known = await query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? AND ${OWN}`,
    table,
  )
  if (known.rows.length === 0) return undefined
  const quoted = `"${table.replaceAll('"', '""')}"`
  const most = Math.min(Math.max(Math.trunc(limit) || MAX_ROWS, 1), MAX_ROWS)
  const read = await query(
    `SELECT rowid AS "__rowid__", * FROM ${quoted} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
    after,
    most,
  )
  const rows: unknown[][] = []
  let bytes = 0
  for (const row of read.rows) {
    const sent = row.map(wire)
    bytes += JSON.stringify(sent).length
    rows.push(sent)
    // A page that grew large ends early; the next one starts after its last row.
    if (bytes > MAX_PAGE_BYTES) break
  }
  const last = rows.at(-1)?.[0]
  const whole = rows.length === read.rows.length && read.rows.length < most
  return {
    columns: read.columns.slice(1),
    rows,
    next: whole || typeof last !== "number" ? null : last,
  }
}

/**
 * Answer a request at the door for one database: `…/schema` or `…/rows?table=&after=&limit=`.
 * `more` is added to the schema's answer (an object's alarm). The caller has checked the token.
 */
export async function answerExport(
  url: URL,
  query: ExportQuery,
  more?: () => Promise<Record<string, unknown>>,
): Promise<Response> {
  const headers = { "cache-control": "no-store" }
  if (url.pathname.endsWith("/schema")) {
    return Response.json({ ...(await exportSchema(query)), ...(await more?.()) }, { headers })
  }
  if (url.pathname.endsWith("/rows")) {
    const table = url.searchParams.get("table") ?? ""
    const page = await exportRows(
      query,
      table,
      Number(url.searchParams.get("after") ?? 0) || 0,
      Number(url.searchParams.get("limit") ?? MAX_ROWS),
    )
    if (page === undefined)
      return Response.json({ error: "No such table" }, { status: 404, headers })
    return Response.json(page, { headers })
  }
  return new Response("Not found", { status: 404, headers })
}
