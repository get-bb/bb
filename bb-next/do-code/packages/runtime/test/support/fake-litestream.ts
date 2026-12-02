import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

/**
 * A Litestream that is not one: its control socket, which answers `register`, `unregister`,
 * `sync` and `list` as Litestream 0.5 does, and its program, which answers `restore`, `ltx` and
 * `unregister`. Every call is written down, in order, as its name and the file it was for.
 * `sync` fails while the replica is "down", and takes as long as it is told to.
 */
export async function fakeLitestream() {
  const dir = mkdtempSync(join(tmpdir(), "docode-litestream-"))
  const socket = join(dir, "ls.sock")
  const bin = join(dir, "litestream")
  const log = join(dir, "calls")
  writeFileSync(log, "")
  const registered = new Set<string>()
  const state = {
    /** What `sync` says of a database's position: in step, at transaction 2. */
    sync: { txid: 2, replicated_txid: 2 },
    /** Where `unregister` says it stopped. */
    final: 2,
    down: false,
    syncMs: 0,
  }
  writeFileSync(
    join(dir, "ltx.json"),
    JSON.stringify([{ max_txid: "0000000000000001" }, { max_txid: "0000000000000002" }]),
  )
  writeFileSync(
    bin,
    `#!/bin/sh
dir=$(dirname "$0")
for last; do :; done
case "$1" in
  unregister) echo "forget $last" >>"$dir/calls" ;;
  ltx) echo "ltx $last" >>"$dir/calls"; cat "$dir/ltx.json" ;;
  restore) echo "restore $*" >>"$dir/calls"
    out=; prev=; for arg; do [ "$prev" = "-o" ] && out=$arg; prev=$arg; done
    if [ -e "$dir/replica.db" ]; then cp "$dir/replica.db" "$out"
    else case " $* " in *" -if-replica-exists "*) exit 0 ;; esac; echo "no backups found" >&2; exit 1; fi ;;
  *) echo "$*" >>"$dir/calls" ;;
esac
`,
  )
  chmodSync(bin, 0o755)
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const what = (request.url ?? "/").slice(1)
      const body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString())
      const path = (body as { path?: string }).path ?? ""
      appendFileSync(log, `${what}${path === "" ? "" : ` ${path}`}\n`)
      const answer = (status: number, value: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(value))
      if (what === "list") {
        return answer(200, {
          databases: [...registered].map((path) => ({ path, status: "replicating" })),
        })
      }
      if (what === "register") {
        const status = registered.has(path) ? "already_registered" : "registered"
        registered.add(path)
        return answer(200, { status, path })
      }
      if (what === "unregister") {
        const status = registered.delete(path) ? "unregistered" : "already_unregistered"
        return answer(200, { status, path, txid: status === "unregistered" ? state.final : 0 })
      }
      if (what === "sync") {
        setTimeout(() => {
          if (state.down) return answer(500, { error: "sync database: the replica is down" })
          if (!registered.has(path)) return answer(500, { error: `database not found: ${path}` })
          answer(200, { status: "synced", path, ...state.sync })
        }, state.syncMs)
        return
      }
      answer(404, { error: `no such command: ${what}` })
    })
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  const data = join(dir, "data")
  mkdirSync(data)
  return {
    dir,
    bin,
    socket,
    data,
    state,
    registered: () => [...registered],
    /** Leave a database with it, as a server that stopped did. */
    register: (file: string) => void registered.add(file),
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    /** The calls made since this was last asked, or since the start. */
    forgetCalls: () => writeFileSync(log, ""),
    /** Set what it says: the sync's answer, where unregistering stopped, the bucket's newest. */
    says: (sync: { txid: number; replica_txid: number }, final: number, newest: string) => {
      state.sync = { txid: sync.txid, replicated_txid: sync.replica_txid }
      state.final = final
      writeFileSync(join(dir, "ltx.json"), JSON.stringify([{ max_txid: newest }]))
    },
    /** What a restore from the bucket gives back, or nothing. */
    replicaHolds: (file: string | undefined) =>
      file === undefined
        ? rmSync(join(dir, "replica.db"), { force: true })
        : copyFileSync(file, join(dir, "replica.db")),
    replica: join(dir, "replica.db"),
    hasReplica: () => existsSync(join(dir, "replica.db")),
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

export type FakeLitestream = Awaited<ReturnType<typeof fakeLitestream>>
