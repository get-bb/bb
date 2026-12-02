// Where the page keeps the last state of each thread at rest that its person opened, so that a
// thread opened again (after a reload, or while the gateway cannot be reached) is drawn at once
// from what was kept, and then from its socket's snapshot: IndexedDB, `do-code:threads`, one
// record per thread under `<user id>:<thread id>`. Only one person's are kept: whoever signed in
// last.
import type { ThreadState } from "@do-code/protocol"
import type { ThreadStorage } from "../thread.ts"

const DATABASE = "do-code:threads"
const STORE = "threads"
/** What a kept record says it is: another shape (an older build's) is dropped as read. */
const VERSION = 1

type Kept = { v: number; state: ThreadState }

// What of IndexedDB is used here, said here: the page is also checked for Workers, which have no DOM.
type Request<T> = { result: T; error: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null }
type Store = {
  get(key: string): Request<unknown>
  put(value: unknown, key: string): Request<unknown>
  delete(key: unknown): Request<unknown>
  getAllKeys(): Request<unknown[]>
  clear(): Request<unknown>
}
type Database = {
  objectStoreNames: { contains(name: string): boolean }
  createObjectStore(name: string): unknown
  transaction(name: string, mode: "readonly" | "readwrite"): { objectStore(name: string): Store }
  close(): void
}
type Factory = {
  open(name: string, version?: number): Request<Database> & { onupgradeneeded: (() => void) | null }
}
const factory = (): Factory | undefined => (globalThis as { indexedDB?: Factory }).indexedDB

function opened(): Promise<Database> | undefined {
  const indexedDB = factory()
  if (indexedDB === undefined) return undefined
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

const done = <T>(request: Request<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

/** A person's kept threads, where the browser has IndexedDB. */
export function storedThreads(userId: string): ThreadStorage | undefined {
  const database = opened()
  if (database === undefined) return undefined
  database.catch(() => {})
  const prefix = `${userId}:`
  const store = async (mode: "readonly" | "readwrite") =>
    (await database).transaction(STORE, mode).objectStore(STORE)
  // Another person's threads go as this one's are first kept.
  void (async () => {
    const all = await store("readwrite")
    const keys = await done(all.getAllKeys())
    for (const key of keys) if (typeof key !== "string" || !key.startsWith(prefix)) all.delete(key)
  })().catch(() => {})
  return {
    async load(threadId) {
      try {
        const kept = (await done((await store("readonly")).get(`${prefix}${threadId}`))) as Kept | undefined
        return kept?.v === VERSION ? kept.state : undefined
      } catch {
        return undefined
      }
    },
    save(threadId, state) {
      void store("readwrite")
        .then((all) => all.put({ v: VERSION, state } satisfies Kept, `${prefix}${threadId}`))
        .catch(() => {})
    },
    remove(threadId) {
      void store("readwrite")
        .then((all) => all.delete(`${prefix}${threadId}`))
        .catch(() => {})
    },
  }
}
