// A rehearsal: a server running on a copy of another deployment's data, which must not act on
// the world with what the copy holds (`DOCODE_REHEARSAL`).
//
// The copy has people's sign-ins to model providers and to GitHub in it. A provider may give
// out a new refresh token each time one is used and stop taking the old: a copy that refreshed
// a sign-in would sign its owner out of the deployment the copy was made of. So nothing leaves
// this process for another machine: every request made with `fetch`, and every one made with
// Node's `http` and `https` (which the socket library and some providers' own use), is refused
// before it is sent, and what was refused is said in the log by its host. With that, threads
// are not woken by the clock either (the namespace's `timers`), so nothing polls, runs on a
// schedule or carries a run on by itself.
import http from "node:http"
import https from "node:https"
import { syncBuiltinESMExports } from "node:module"

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

export class RefusedInRehearsal extends Error {
  constructor(host: string) {
    super(
      `This server is a rehearsal on a copy of another deployment's data (DOCODE_REHEARSAL): it does not reach ${host}, or anything else outside itself.`,
    )
    this.name = "RefusedInRehearsal"
  }
}

/** What was refused, by host: for whoever checks that the rehearsal held. */
export const refused = new Map<string, number>()

function refuse(host: string, log: (line: string) => void): RefusedInRehearsal {
  const count = (refused.get(host) ?? 0) + 1
  refused.set(host, count)
  // The host and nothing else of the address: a path or a query may hold a token.
  if (count <= 3 || count % 100 === 0) log(`[rehearsal] refused a request to ${host} (${count})`)
  return new RefusedInRehearsal(host)
}

const hostOf = (target: unknown): string | undefined => {
  if (typeof target === "string") {
    try {
      return new URL(target).hostname
    } catch {
      return undefined
    }
  }
  if (target instanceof URL) return target.hostname
  if (target instanceof Request) return new URL(target.url).hostname
  if (typeof target === "object" && target !== null) {
    const options = target as { hostname?: unknown; host?: unknown }
    const named = options.hostname ?? options.host
    return typeof named === "string" ? named.replace(/:\d+$/, "") : undefined
  }
  return undefined
}

/**
 * Refuse, from here on, every request this process would make to another machine. `allowed`
 * names the hosts that are the copy's own storage and not the world: the bucket its files are in.
 */
export function enterRehearsal(
  allowed: readonly string[] = [],
  log: (line: string) => void = console.log,
): void {
  for (const host of allowed) if (host.trim() !== "") LOCAL.add(host.trim())
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const host = hostOf(input)
    if (host !== undefined && LOCAL.has(host)) return realFetch(input, init)
    throw refuse(host ?? "an address it could not read", log)
  }) as typeof fetch

  for (const module of [http, https]) {
    for (const name of ["request", "get"] as const) {
      const real = module[name] as (...args: unknown[]) => unknown
      ;(module as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        // (url[, options][, callback]) or (options[, callback]): the options say where, when
        // there are any, and the address when there are none.
        const where =
          typeof args[0] === "string" || args[0] instanceof URL
            ? (hostOf(args[0]) ?? hostOf(args[1]))
            : hostOf(args[0])
        if (where !== undefined && LOCAL.has(where)) return real.apply(module, args)
        throw refuse(where ?? "an address it could not read", log)
      }
    }
  }
  // What was imported by name from `node:http` and `node:https` is these functions too.
  syncBuiltinESMExports()
  log("[rehearsal] This server reaches nothing outside itself, and wakes no thread by the clock.")
}
