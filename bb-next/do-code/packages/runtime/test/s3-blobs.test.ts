import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { S3BlobStore, s3FromUrl } from "../src/node/s3-blobs.ts"

/** A bucket, as much of one as the store asks of it: objects by path, and a listing by prefix. */
const objects = new Map<string, { body: Buffer; type: string | undefined }>()
const seen: { method: string; path: string; signed: boolean }[] = []
let server: Server
let endpoint: string

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://bucket")
    const key = decodeURIComponent(url.pathname.replace(/^\/files\/?/, ""))
    seen.push({
      method: request.method!,
      path: url.pathname,
      signed:
        /^AWS4-HMAC-SHA256 Credential=key\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/.test(
          request.headers.authorization ?? "",
        ),
    })
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      if (request.method === "PUT") {
        objects.set(key, { body: Buffer.concat(chunks), type: request.headers["content-type"] })
        return response.writeHead(200).end()
      }
      if (request.method === "DELETE") {
        objects.delete(key)
        return response.writeHead(204).end()
      }
      if (key === "" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? ""
        const listed = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
        return response
          .writeHead(200)
          .end(
            `<ListBucketResult>${listed
              .map(
                (name) =>
                  `<Contents><Key>${name.replaceAll("&", "&amp;")}</Key><Size>${objects.get(name)!.body.length}</Size><LastModified>2026-11-12T00:00:00.000Z</LastModified></Contents>`,
              )
              .join("")}</ListBucketResult>`,
          )
      }
      const object = objects.get(key)
      if (object === undefined) return response.writeHead(404).end()
      const headers = {
        "content-type": object.type ?? "application/octet-stream",
        "last-modified": "Thu, 12 Nov 2026 00:00:00 GMT",
      }
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "")
      if (range !== null) {
        const from = Number(range[1])
        if (from >= object.body.length) return response.writeHead(416).end()
        const part = object.body.subarray(from, Number(range[2]) + 1)
        return response
          .writeHead(206, {
            ...headers,
            "content-range": `bytes ${from}-${from + part.length - 1}/${object.body.length}`,
          })
          .end(request.method === "HEAD" ? undefined : part)
      }
      response
        .writeHead(200, { ...headers, "content-length": object.body.length })
        .end(request.method === "HEAD" ? undefined : object.body)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => void server.close())

describe("blobs in a bucket with an S3 API", () => {
  it("stores, reads, reads a part of, lists and deletes, under the keys the Cloudflare deployment uses", async () => {
    const { options, prefix } = s3FromUrl(
      `s3://files?endpoint=${encodeURIComponent(endpoint)}&region=auto`,
      {
        accessKeyId: "key",
        secretAccessKey: "secret",
      },
    )
    expect(prefix).toBe("")
    // A workspace's files: its name percent-encoded in the key, as `R2BlobStore` is given it.
    const store = new S3BlobStore(options, `workspaces/${encodeURIComponent("personal:u1")}/`)
    await store.put("pictures/a b.png", new Uint8Array([1, 2, 3, 4, 5]), {
      contentType: "image/png",
    })
    await store.put("notes.txt", new TextEncoder().encode("hello"))
    expect([...objects.keys()].sort()).toEqual([
      "workspaces/personal%3Au1/notes.txt",
      "workspaces/personal%3Au1/pictures/a b.png",
    ])
    const got = await store.get("pictures/a b.png")
    expect(got).toMatchObject({ key: "pictures/a b.png", size: 5, contentType: "image/png" })
    expect([...(await got!.bytes())]).toEqual([1, 2, 3, 4, 5])
    expect([...(await store.getRange("pictures/a b.png", 1, 3))!]).toEqual([2, 3, 4])
    expect([...(await store.getRange("pictures/a b.png", 9, 3))!]).toEqual([])
    expect(await store.head("pictures/a b.png")).toMatchObject({
      size: 5,
      contentType: "image/png",
    })
    expect(await store.get("nothing")).toBeUndefined()
    expect(await store.getRange("nothing", 0, 1)).toBeUndefined()
    // A short listing says what kind of file each is.
    expect(await store.list("pictures/")).toMatchObject([
      { key: "pictures/a b.png", size: 5, contentType: "image/png" },
    ])
    expect((await store.list("")).map((object) => object.key)).toEqual([
      "notes.txt",
      "pictures/a b.png",
    ])
    await store.delete("notes.txt")
    await store.delete("notes.txt")
    expect((await store.list("")).map((object) => object.key)).toEqual(["pictures/a b.png"])
    expect(seen.every((request) => request.signed)).toBe(true)
    // The key's own percent sign is encoded again on the way, so the bucket sees the key itself.
    expect(seen.some((request) => request.path.includes("personal%253Au1"))).toBe(true)
  })

  it("reads where to from an address like Litestream's", () => {
    expect(
      s3FromUrl("s3://bucket/some/prefix?endpoint=acct.r2.cloudflarestorage.com", {
        accessKeyId: "a",
        secretAccessKey: "b",
      }),
    ).toMatchObject({
      prefix: "some/prefix/",
      options: {
        bucket: "bucket",
        endpoint: "https://acct.r2.cloudflarestorage.com",
        region: "auto",
      },
    })
  })
})
