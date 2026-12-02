import { SELF, env } from "cloudflare:test"
import { expect, it } from "vitest"
import { pageLinkFor, UPLOAD_LINK_THREAD } from "@do-code/server"

const SECRET = "only-for-these-tests-0123456789abcdef"

it("serves a large file from R2 whole and by range, a piece at a time, from an upload and a thread", async () => {
  const db = (env as unknown as { DB: D1Database }).DB
  await db.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await db.exec(
    "INSERT OR REPLACE INTO user (id,name,email,emailVerified) VALUES ('filer','Filer','filer@example.com',1)",
  )
  const size = 3 * 1024 * 1024 + 777
  const bytes = Uint8Array.from({ length: size }, (_, at) => at % 241)
  const id = `u${"9f".repeat(16)}`
  const bucket = (env as unknown as { BLOBS: R2Bucket }).BLOBS
  await bucket.put(`uploads/filer/${id}`, bytes, { httpMetadata: { contentType: "video/mp4" } })
  const open = (path: string, init?: RequestInit) =>
    SELF.fetch(new Request(new URL(path, "http://docode.test"), init))

  const waiting = (
    await pageLinkFor(SECRET, { kind: "upload", threadId: UPLOAD_LINK_THREAD, id, userId: "filer" })
  ).url
  const piece = await open(waiting, { headers: { range: "bytes=1048570-2097160" } })
  expect(piece.status).toBe(206)
  expect(new Uint8Array(await piece.arrayBuffer())).toEqual(bytes.slice(1048570, 2097161))

  const headers = { "x-test-user": "filer", "content-type": "application/json" }
  const created = await SELF.fetch("http://docode.test/api/v1/threads", {
    method: "POST",
    headers,
    body: JSON.stringify({ text: "hi" }),
  })
  const createdBody = (await created.json()) as { id: string }
  expect(created.status, JSON.stringify(createdBody)).toBeLessThan(300)
  const threadId = createdBody.id
  const sent = await SELF.fetch(`http://docode.test/api/v1/threads/${threadId}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      text: "a clip",
      requestId: "large-file-message",
      files: [{ id, name: "clip.mp4", mimeType: "video/mp4", size }],
    }),
  })
  expect(sent.status, await sent.text()).toBeLessThan(300)
  const url = (await pageLinkFor(SECRET, { kind: "file", threadId, id, userId: "filer" })).url
  let whole: Response | undefined
  // The thread takes the file in as it starts.
  for (let tries = 0; tries < 50; tries++) {
    whole = await open(url)
    if (whole.status === 200) break
    await whole.arrayBuffer()
    await new Promise((done) => setTimeout(done, 100))
  }
  expect(whole!.status).toBe(200)
  expect(whole!.headers.get("content-length")).toBe(String(size))
  expect(new Uint8Array(await whole!.arrayBuffer())).toEqual(bytes)
  const ranged = await open(url, { headers: { range: `bytes=${size - 10}-` } })
  expect(ranged.status).toBe(206)
  expect(ranged.headers.get("content-range")).toBe(`bytes ${size - 10}-${size - 1}/${size}`)
  expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(bytes.slice(size - 10))
}, 60_000)
