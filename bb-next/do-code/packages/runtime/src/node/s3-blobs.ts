import { createHash, createHmac } from "node:crypto"
import type { BlobMetadata, BlobObject, BlobStore } from "../index.ts"

export type S3Options = {
  /** The bucket's S3 endpoint, such as https://<account>.r2.cloudflarestorage.com. */
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly fetch?: typeof fetch
}

/**
 * Where blobs go and how to sign for it, from an address like Litestream's:
 * `s3://bucket/prefix?endpoint=<host>&region=auto`. The keys are the environment's.
 */
export function s3FromUrl(
  address: string,
  keys: { accessKeyId: string; secretAccessKey: string },
): { options: S3Options; prefix: string } {
  const url = new URL(address)
  if (url.protocol !== "s3:") throw new Error(`${address} is not an s3:// address`)
  const endpoint = url.searchParams.get("endpoint")
  if (endpoint === null) throw new Error(`${address} names no endpoint`)
  const prefix = url.pathname.replace(/^\/+|\/+$/g, "")
  return {
    options: {
      endpoint: /^https?:\/\//.test(endpoint) ? endpoint : `https://${endpoint}`,
      bucket: url.hostname,
      region: url.searchParams.get("region") ?? "auto",
      ...keys,
    },
    prefix: prefix === "" ? "" : `${prefix}/`,
  }
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest()
/** A path or query part as S3 wants it signed: everything but the unreserved characters encoded. */
const encode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )

/**
 * `BlobStore` over a bucket with an S3 API (R2, or any other), with no library: six kinds of
 * request, signed here (Signature Version 4). `prefix` scopes every key. An object's key under
 * the bucket is the same one the Cloudflare deployment's `R2BlobStore` uses for it, so the two
 * read and write the same bucket.
 */
export class S3BlobStore implements BlobStore {
  /** A listing of no more than this many files says what kind each is. */
  static readonly DESCRIBED = 20
  readonly #s3: S3Options
  readonly #prefix: string

  constructor(s3: S3Options, prefix = "") {
    this.#s3 = s3
    this.#prefix = prefix
  }

  async #request(
    method: string,
    key: string | undefined,
    options: {
      query?: Record<string, string>
      headers?: Record<string, string>
      body?: Uint8Array
    } = {},
  ): Promise<Response> {
    const { endpoint, bucket, region, accessKeyId, secretAccessKey } = this.#s3
    const host = new URL(endpoint).host
    const path = `/${bucket}${key === undefined ? "" : `/${key.split("/").map(encode).join("/")}`}`
    const query = Object.entries(options.query ?? {})
      .map(([name, value]) => `${encode(name)}=${encode(value)}`)
      .sort()
      .join("&")
    const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "")
    const day = now.slice(0, 8)
    const payload = sha256(options.body ?? "")
    const headers: Record<string, string> = {
      ...options.headers,
      host,
      "x-amz-content-sha256": payload,
      "x-amz-date": now,
    }
    const signed = Object.keys(headers)
      .map((name) => name.toLowerCase())
      .sort()
    const canonical = [
      method,
      path,
      query,
      ...signed.map((name) => `${name}:${headers[name]!.trim()}`),
      "",
      signed.join(";"),
      payload,
    ].join("\n")
    const scope = `${day}/${region}/s3/aws4_request`
    const toSign = ["AWS4-HMAC-SHA256", now, scope, sha256(canonical)].join("\n")
    const key4 = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), "s3"), "aws4_request")
    const signature = createHmac("sha256", key4).update(toSign).digest("hex")
    const { host: _host, ...sent } = headers
    return (this.#s3.fetch ?? fetch)(`${endpoint}${path}${query === "" ? "" : `?${query}`}`, {
      method,
      headers: {
        ...sent,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${signature}`,
      },
      // Bytes, as every `fetch` takes them, whichever library's types describe it here.
      ...(options.body === undefined
        ? {}
        : { body: options.body as unknown as NonNullable<RequestInit["body"]> }),
    })
  }

  async #failed(what: string, response: Response): Promise<never> {
    throw new Error(`${what} failed: the bucket answered ${response.status}`)
  }

  async put(key: string, data: Uint8Array, metadata?: BlobMetadata): Promise<void> {
    const response = await this.#request("PUT", this.#prefix + key, {
      body: data,
      headers: metadata?.contentType ? { "content-type": metadata.contentType } : {},
    })
    if (!response.ok) await this.#failed("Storing a file", response)
    await response.arrayBuffer()
  }

  #described(key: string, response: Response): BlobObject {
    const modified = Date.parse(response.headers.get("last-modified") ?? "")
    const range = /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1]
    return {
      key,
      size: Number(range ?? response.headers.get("content-length") ?? 0),
      contentType: response.headers.get("content-type") ?? undefined,
      uploadedAt: Number.isNaN(modified) ? Date.now() : modified,
    }
  }

  async get(key: string) {
    const response = await this.#request("GET", this.#prefix + key)
    if (response.status === 404) return undefined
    if (!response.ok) await this.#failed("Reading a file", response)
    const read = response.arrayBuffer()
    return { ...this.#described(key, response), bytes: async () => new Uint8Array(await read) }
  }

  async getRange(key: string, offset: number, length: number): Promise<Uint8Array | undefined> {
    if (length <= 0) return (await this.head(key)) === undefined ? undefined : new Uint8Array()
    const response = await this.#request("GET", this.#prefix + key, {
      headers: { range: `bytes=${offset}-${offset + length - 1}` },
    })
    if (response.status === 404) return undefined
    // Past the end of the object: nothing is there to read.
    if (response.status === 416) return new Uint8Array()
    if (!response.ok) await this.#failed("Reading part of a file", response)
    return new Uint8Array(await response.arrayBuffer())
  }

  async head(key: string): Promise<BlobObject | undefined> {
    const response = await this.#request("HEAD", this.#prefix + key)
    if (response.status === 404) return undefined
    if (!response.ok) await this.#failed("Looking at a file", response)
    return this.#described(key, response)
  }

  async delete(key: string): Promise<void> {
    const response = await this.#request("DELETE", this.#prefix + key)
    if (!response.ok && response.status !== 404) await this.#failed("Deleting a file", response)
    await response.arrayBuffer()
  }

  async list(prefix: string): Promise<BlobObject[]> {
    const objects: {
      key: string
      size: number
      contentType: string | undefined
      uploadedAt: number
    }[] = []
    let token: string | undefined
    do {
      const response = await this.#request("GET", undefined, {
        query: {
          "list-type": "2",
          prefix: this.#prefix + prefix,
          ...(token === undefined ? {} : { "continuation-token": token }),
        },
      })
      if (!response.ok) await this.#failed("Listing files", response)
      const page = await response.text()
      for (const [, entry] of page.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
        const key = unescape(/<Key>(.*?)<\/Key>/s.exec(entry!)?.[1] ?? "")
        objects.push({
          key: key.slice(this.#prefix.length),
          size: Number(/<Size>(\d+)<\/Size>/.exec(entry!)?.[1] ?? 0),
          contentType: undefined as string | undefined,
          uploadedAt:
            Date.parse(/<LastModified>(.*?)<\/LastModified>/.exec(entry!)?.[1] ?? "") || 0,
        })
      }
      token = /<NextContinuationToken>(.*?)<\/NextContinuationToken>/s.exec(page)?.[1]
      token = token === undefined ? undefined : unescape(token)
    } while (token !== undefined)
    // A short listing (the one file of a message, say) is asked what each file is, as a
    // bucket's own listing can say and this one cannot. A long one is only keys and sizes.
    if (objects.length <= S3BlobStore.DESCRIBED) {
      await Promise.all(
        objects.map(async (object) => {
          object.contentType = (await this.head(object.key))?.contentType
        }),
      )
    }
    return objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  }
}

const unescape = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
