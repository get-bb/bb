import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { DaemonCore } from "@do-code/computers/daemon"
import { nodeDaemonIO } from "@do-code/computers/node"
import { definePlugin, type ServerApi } from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import type { SocketLike } from "@do-code/runtime/node"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type Machine, machines, type Pairing } from "../machines/contract.ts"
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts"

/** Reads a picture as the web app does for a reply's `![](path)`: no machine named. */
const pictures = definePlugin({
  manifest: { id: "pictures-under-test" },
  server(bb: ServerApi) {
    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return
    bb.agent.extend({
      tools: [
        defineTool({
          name: "file_media",
          description: "Read a picture",
          parameters: Type.Object({ path: Type.String(), kept: Type.Optional(Type.Boolean()) }),
          execute: async (input) => ({
            output: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  await bb.call(machines.readMedia, { threadId: thread.id, ...input }),
                ),
              },
            ],
          }),
        }),
      ],
    })
  },
})

/** An RGB PNG of noise, which does not compress: a rendered scene or a photo, as a PNG. */
function noisyPng(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, "latin1")
    out.set(data, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc((width * 3 + 1) * height)
  let seed = 3
  for (let index = 0; index < rows.length; index++) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    // Each row starts with its filter, none.
    rows[index] = index % (width * 3 + 1) === 0 ? 0 : 100 + ((seed >>> 16) % 64)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ])
}

/** An in-memory WebSocket: `like` is the server's end, `client` the daemon's. */
function socketPair() {
  const server = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  }
  const clientMessages: ((data: string) => void)[] = []
  const closed = Promise.withResolvers<number>()
  let state = 1
  const like: SocketLike = {
    get readyState() {
      return state
    },
    send: (data) => queueMicrotask(() => clientMessages.forEach((listener) => listener(data))),
    close: (code = 1000) => {
      if (state !== 1) return
      state = 3
      closed.resolve(code)
      server.close.forEach((listener) => listener(code, ""))
    },
    on: (event: string, listener: never) => {
      if (event === "message" || event === "close") server[event].push(listener)
      return like
    },
  }
  return {
    like,
    client: {
      send: (data: string) => {
        if (state !== 1) return false
        queueMicrotask(() => server.message.forEach((listener) => listener(data, false)))
        return true
      },
      onMessage: (listener: (data: string) => void) => void clientMessages.push(listener),
      closed: closed.promise,
    },
  }
}

type Started = { code: string; pollToken: string; verifyUrl: string }
type Polled = { status: string; computerId?: string; name?: string; token?: string }

describe("a person's own computer", () => {
  let bb: Bb
  let team: string
  beforeAll(async () => {
    // A request about a command waits this long for a dropped connection to come back.
    // A command waited for is followed in one call for this long, before its end is waited for.
    bb = await deployment({ DOCODE_LINK_RECONNECT_MS: "1500", DOCODE_FOLLOW_FIRST_MS: "300" }, [
      pictures,
    ])
    await bb.person("maya")
    // A team of sawyer's that maya has joined.
    const made = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Team",
    })
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${made.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    const key = sent.invitations[0]!.link.split("/").at(-1)!
    await bb.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`)
    team = made.id
  })
  /** The server's end of every daemon's connection, to hang up before the deployment closes. */
  const open: SocketLike[] = []
  afterAll(async () => {
    for (const socket of open) socket.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await bb.close()
  })

  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await bb.request(null, "POST", path, body)
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const connectRequest = (token: string) =>
    new Request("http://docode.test/api/computers/connect", {
      headers: { authorization: `Bearer ${token}`, upgrade: "websocket" },
    })

  /** What the daemon does on its first run, up to holding a token. A person confirms the code. */
  async function pair(
    name: string,
    options: { readOnly?: boolean; workspaceId?: string; shared?: boolean } = {},
  ) {
    const home = mkdtempSync(join(tmpdir(), "docode-paired-home-"))
    const started = await post<Started>("/api/computers/pair/start", {
      name,
      hostname: "test-box",
      platform: "linux",
      home,
      readOnly: options.readOnly === true,
    })
    const code = new URL(started.verifyUrl).searchParams.get("code")
    expect(code).toBe(started.code)
    const machine = await bb.api<Machine>(
      "sawyer",
      "POST",
      `/api/v1/machines/pairing/${started.code}`,
      { workspaceId: options.workspaceId, shared: options.shared },
    )
    const polled = await post<Polled>("/api/computers/pair/poll", {
      pollToken: started.pollToken,
    })
    return { home, started, machine, polled }
  }

  /** The daemon proper: a real core over real files, on the other end of a socket to its link. */
  async function connect(token: string, home: string, readOnly = false, said: object = {}) {
    const admitted = await bb.admitDaemon(connectRequest(token))
    expect(admitted).toBeDefined()
    const sockets = socketPair()
    open.push(sockets.like)
    const daemon = new DaemonCore(
      nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
      sockets.client.send,
      { readOnly, watchEveryMs: 100 },
    )
    /** Every frame the link sent it. */
    const frames: Record<string, unknown>[] = []
    sockets.client.onMessage((data) => {
      frames.push(JSON.parse(data) as Record<string, unknown>)
      daemon.onFrame(data)
    })
    await bb.connectComputer(admitted!.computerId, sockets.like, admitted!.request)
    sockets.client.send(
      JSON.stringify({
        t: "hello",
        platform: "linux",
        hostname: "test-box",
        home,
        readOnly,
        version: "test",
        jobs: true,
        ...said,
      }),
    )
    daemon.onOpen()
    return {
      computerId: admitted!.computerId,
      closed: sockets.client.closed,
      /** The connection drops, as when the computer sleeps or its daemon stops. */
      drop: () => sockets.like.close(1006),
      frames,
    }
  }

  it("pairs by a code a person confirms, and hands the token over once", async () => {
    const home = mkdtempSync(join(tmpdir(), "docode-paired-home-"))
    const started = await post<Started>("/api/computers/pair/start", {
      name: "Sawyer's Laptop",
      hostname: "test-box",
      platform: "linux",
      home,
      readOnly: false,
    })
    // Nothing to collect until a person agrees.
    const poll = () => post<Polled>("/api/computers/pair/poll", { pollToken: started.pollToken })
    expect(await poll()).toEqual({ status: "pending" })
    // The page the link opens shows what is asking, to someone signed in.
    const path = `/api/v1/machines/pairing/${started.code}`
    expect((await bb.request(null, "GET", path)).status).toBeGreaterThanOrEqual(400)
    expect(await bb.api<Pairing>("sawyer", "GET", path)).toMatchObject({
      name: "sawyer-s-laptop",
      hostname: "test-box",
      home,
      readOnly: false,
    })
    const machine = await bb.api<Machine>("sawyer", "POST", path, { name: "laptop" })
    expect(machine).toMatchObject({
      name: "laptop",
      kind: "paired",
      personal: true,
      ownerId: "sawyer",
      shared: false,
      online: false,
    })
    // A code is good once.
    expect((await bb.request("maya", "POST", path, {})).status).toBe(404)

    const polled = await poll()
    expect(polled).toMatchObject({ status: "approved", computerId: machine.id, name: "laptop" })
    expect(polled.token).toEqual(expect.any(String))
    expect(await poll()).toEqual({ status: "expired" })

    // Only the token admits a daemon, and it is admitted as that computer.
    expect(await bb.admitDaemon(connectRequest("docodec_not-a-token"))).toBeUndefined()
    expect(await bb.admitDaemon(connectRequest(started.pollToken))).toBeUndefined()
    expect((await bb.admitDaemon(connectRequest(polled.token!)))?.computerId).toBe(machine.id)
    await connect(polled.token!, home)
    const { machines } = await bb.api<{ machines: Machine[] }>("sawyer", "GET", "/api/v1/machines")
    expect(machines.find((one) => one.id === machine.id)).toMatchObject({ online: true })
    // A paired computer is not a kind of machine to add from a list.
    const { kinds } = await bb.api<{ kinds: { id: string }[] }>(
      "sawyer",
      "GET",
      "/api/v1/machines/kinds",
    )
    expect(kinds.map((kind) => kind.id)).not.toContain("paired")
  })

  it("runs a call there only when the call names it", async () => {
    const { home, polled } = await pair("desk")
    await connect(polled.token!, home)
    const thread = await newThread(bb)
    const named = await callTool(bb, thread.id, "bash", {
      command: "echo on-my-computer > proof.txt && pwd",
      machine: "desk",
    })
    expect(named.call.status).toBe("done")
    expect(named.call.output).toContain(home)
    expect(readFileSync(join(home, "proof.txt"), "utf8")).toBe("on-my-computer\n")
    // The file tools reach it the same way.
    writeFileSync(join(home, "note.txt"), "left by its owner\n")
    const read = await callTool(bb, thread.id, "read", { path: "note.txt", machine: "desk" })
    expect(read.call.output).toContain("left by its owner")

    // Without a name, a call runs on the thread's own shell and not on anybody's computer.
    const unnamed = await callTool(bb, thread.id, "bash", {
      command: "echo elsewhere > stray.txt && cat proof.txt || echo not-here",
    })
    expect(unnamed.call.output).toContain("not-here")
    expect(existsSync(join(home, "stray.txt"))).toBe(false)
  })

  it("has a picture read there made smaller there, where the daemon can", async () => {
    const { home, polled } = await pair("easel")
    await connect(polled.token!, home, false, { images: true })
    writeFileSync(join(home, "shot.png"), noisyPng(800, 500))
    const thread = await newThread(bb)
    const read = await callTool(bb, thread.id, "read", { path: "shot.png", machine: "easel" })
    expect(read.call.status).toBe("done")
    expect(read.call.output).toContain(
      "Read image file [image/jpeg]. Converted from image/png to image/jpeg.",
    )
    expect(read.call.output).not.toContain("Resized")
    // From a daemon that cannot, the picture is read as it is.
    const { home: other, polled: older } = await pair("old-easel")
    await connect(older.token!, other)
    writeFileSync(join(other, "shot.png"), noisyPng(40, 30))
    const plain = await callTool(bb, thread.id, "read", { path: "shot.png", machine: "old-easel" })
    expect(plain.call.output).toContain("Read image file [image/png].")
  })

  it("keeps a reply's pictures from a computer the thread's calls named", async () => {
    const { home, polled } = await pair("gallery")
    await connect(polled.token!, home)
    const thread = await newThread(bb)
    const shot = join(home, "kept.png")
    writeFileSync(shot, noisyPng(4, 4))
    // The thread works on its own shell, and reaches the computer only by naming it.
    await callTool(bb, thread.id, "bash", { command: "true", machine: "gallery" })
    const media = async (path: string, kept?: boolean) =>
      JSON.parse(
        (await callTool(bb, thread.id, "file_media", { path, ...(kept ? { kept } : {}) })).call
          .output as string,
      ) as { data: string | null; mimeType?: string }

    // A picture no reply showed is read where it is, on the computer that was named.
    writeFileSync(join(home, "live.png"), noisyPng(2, 2))
    expect(await media(join(home, "live.png"))).toMatchObject({ mimeType: "image/png" })
    expect((await media(join(home, "live.png"), true)).data).toBeNull()

    // The echo model's reply repeats the picture, which is kept from the computer.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: `![kept](${shot})`,
      requestId: "picture-reply",
    })
    await bb.follow("sawyer", thread.id, settled)
    let kept: { data: string | null } = { data: null }
    for (let tries = 0; tries < 40 && kept.data === null; tries++) {
      kept = await media(shot, true)
      if (kept.data === null) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(Buffer.from(kept.data!, "base64").equals(Buffer.from(noisyPng(4, 4)))).toBe(true)
  })

  it("serves only its owner's threads until it is shared", async () => {
    const { home, polled, machine } = await pair("studio", { workspaceId: team })
    expect(machine).toMatchObject({ workspaceId: team, shared: false })
    await connect(polled.token!, home)
    const before = await newThread(bb, "maya", { workspaceId: team })
    const refused = await callTool(
      bb,
      before.id,
      "bash",
      { command: "echo maya > maya.txt", machine: "studio" },
      "maya",
    )
    expect(refused.call.status).toBe("error")
    expect(refused.call.output).toContain('no machine called "studio"')
    expect(existsSync(join(home, "maya.txt"))).toBe(false)
    const seen = async () =>
      (
        await bb.api<{ machines: Machine[] }>("maya", "GET", `/api/v1/machines?workspaceId=${team}`)
      ).machines.map((one) => one.name)
    expect(await seen()).not.toContain("studio")

    // Sharing is the owner's to do.
    const path = `/api/v1/machines/${machine.id}`
    // So is telling its daemon to update. This one does not keep itself up to date.
    expect((await bb.request("maya", "POST", `${path}/update-daemon`, {})).status).toBe(403)
    expect(await bb.api("sawyer", "POST", `${path}/update-daemon`, {})).toEqual({ told: false })
    expect((await bb.request("maya", "PATCH", path, { shared: true })).status).toBe(403)
    expect(await bb.api<Machine>("sawyer", "PATCH", path, { shared: true })).toMatchObject({
      shared: true,
    })
    expect(await seen()).toContain("studio")
    const after = await newThread(bb, "maya", { workspaceId: team })
    const allowed = await callTool(
      bb,
      after.id,
      "bash",
      { command: "echo maya > maya.txt", machine: "studio" },
      "maya",
    )
    expect(allowed.call.status).toBe("done")
    expect(readFileSync(join(home, "maya.txt"), "utf8")).toBe("maya\n")

    // No longer shared, it is out of her thread's reach from the very next call.
    await bb.api<Machine>("sawyer", "PATCH", path, { shared: false })
    const stopped = await callTool(
      bb,
      after.id,
      "bash",
      { command: "echo maya > again.txt", machine: "studio" },
      "maya",
    )
    expect(stopped.call.status).toBe("error")
    expect(existsSync(join(home, "again.txt"))).toBe(false)

    // A name another of the owner's computers answers to is refused, and a free one is taken.
    expect((await bb.request("sawyer", "PATCH", path, { name: "desk" })).status).toBe(409)
    expect(await bb.api<Machine>("sawyer", "PATCH", path, { name: "Den" })).toMatchObject({
      name: "den",
    })
  })

  it("lets a thread ask for a computer it may not use, and onto it once its owner allows", async () => {
    const { home, polled } = await pair("cellar", { workspaceId: team })
    await connect(polled.token!, home)
    const thread = await newThread(bb, "maya", { workspaceId: team })
    const listed = await callTool(bb, thread.id, "machines", { action: "list" }, "maya")
    expect(listed.call.output).toContain("- cellar (Your computer)")
    expect(listed.call.output).toContain("not shared with this thread: `request` it")

    const asked = await callTool(
      bb,
      thread.id,
      "machines",
      { action: "request", name: "cellar", reason: "The repository is checked out there." },
      "maya",
    )
    expect(asked.call.output).toContain("Asked the owner of cellar")
    const [request] = asked.state.requests
    expect(request).toMatchObject({
      plugin: "machines",
      title: "Let this thread work on cellar?",
      detail: "The repository is checked out there.",
      actions: [
        { id: "allow", label: "Allow", tone: "primary" },
        { id: "deny", label: "Not now" },
      ],
    })
    const answer = (user: string) =>
      bb.request(user, "POST", `/api/v1/machines/${thread.id}/requests/${request!.id}`, {
        action: "allow",
      })
    // The computer is sawyer's: whoever asked does not get to say yes.
    expect((await answer("maya")).status).toBe(403)
    expect((await answer("sawyer")).status).toBe(200)
    // The answer is reported to the thread, which the agent is given a turn for.
    const told = await bb.follow(
      "maya",
      thread.id,
      (next) =>
        !next.busy &&
        next.requests.length === 0 &&
        // The echo model acknowledges the note and stops.
        JSON.stringify(next.messages.at(-1)!.parts).includes("Noted."),
    )
    expect(told.requests).toEqual([])
    const ran = await callTool(bb, thread.id, "bash", { command: "pwd", machine: "cellar" }, "maya")
    expect(ran.call.status).toBe("done")
    expect(ran.call.output).toContain(home)
    // One thread was let on, and no other: the computer is still not shared.
    const other = await newThread(bb, "maya", { workspaceId: team })
    const refused = await callTool(
      bb,
      other.id,
      "bash",
      { command: "pwd", machine: "cellar" },
      "maya",
    )
    expect(refused.call.status).toBe("error")
  })

  it("is not its owner's sessions' on a place until they let one on: everyone there steers it", async () => {
    const { home, polled } = await pair("loft", { workspaceId: team })
    await connect(polled.token!, home)
    writeFileSync(join(home, "secret.txt"), "sawyer's own\n")
    const op = <T>(name: string, input: object) =>
      bb.api<T>("sawyer", "POST", `/api/v1/ops/channels.${name}`, { workspaceId: team, ...input })
    const place = await op<{ id: string }>("create", { name: "loft-talk" })
    const asked = await op<{ id: string; session: { id: string } | null }>("post", {
      channelId: place.id,
      text: "@Agent hello",
    })
    const session = asked.session!.id
    await bb.follow("sawyer", session, (next) => settled(next) && next.messages.length >= 2)
    // Maya writes in the session, as everyone in the channel may, and it runs on Sawyer's
    // sign-in: his own computer is not hers to reach through it.
    const read = await callTool(
      bb,
      session,
      "bash",
      { command: "cat secret.txt; echo maya > maya.txt", machine: "loft" },
      "maya",
    )
    expect(read.call.status).toBe("error")
    expect(read.call.output).not.toContain("sawyer's own")
    expect(existsSync(join(home, "maya.txt"))).toBe(false)
    // It is asked for, as anyone else's computer is, and only Sawyer lets the session on.
    const asking = await callTool(
      bb,
      session,
      "machines",
      { action: "request", name: "loft", reason: "The repository is there." },
      "maya",
    )
    const [request] = asking.state.requests
    expect(request).toMatchObject({ plugin: "machines", title: "Let this thread work on loft?" })
    const answer = (user: string) =>
      bb.request(user, "POST", `/api/v1/machines/${session}/requests/${request!.id}`, {
        action: "allow",
      })
    expect((await answer("maya")).status).toBe(403)
    expect((await answer("sawyer")).status).toBe(200)
    await bb.follow("maya", session, (next) => settled(next) && next.requests.length === 0)
    const ran = await callTool(bb, session, "bash", { command: "pwd", machine: "loft" }, "maya")
    expect(ran.call.status).toBe("done")
    expect(ran.call.output).toContain(home)
  })

  it("says at the front door whether it has a computer's connection, to that computer only", async () => {
    const { home, polled } = await pair("hallway")
    /** What the daemon asks, without a socket, with the token it dials in with. */
    const held = (token?: string) =>
      bb.fetch(
        new Request("http://docode.test/api/computers/connect", {
          headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        }),
      )
    // Paired, and its daemon has not dialled yet.
    expect(await (await held(polled.token!)).json()).toEqual({ online: false })
    const first = await connect(polled.token!, home)
    expect(await (await held(polled.token!)).json()).toEqual({ online: true })
    // A daemon whose socket is somewhere this server does not know of is told so, and dials.
    first.drop()
    expect(await (await held(polled.token!)).json()).toEqual({ online: false })
    await connect(polled.token!, home)
    expect(await (await held(polled.token!)).json()).toEqual({ online: true })
    // Nobody else learns anything: the address takes a socket, and a token it does not know is
    // refused as it is when dialling.
    expect((await held()).status).toBe(426)
    expect((await held("docodec_not-a-token")).status).toBe(401)
    expect((await bb.request("sawyer", "GET", "/api/computers/connect")).status).toBe(426)
  })

  it("cuts the daemon off when it is removed", async () => {
    const { home, polled, machine } = await pair("attic")
    const first = await connect(polled.token!, home)
    const thread = await newThread(bb)
    const worked = await callTool(bb, thread.id, "bash", { command: "echo up", machine: "attic" })
    expect(worked.call.output).toContain("up")

    // While its daemon is away a call fails, saying which computer is not there.
    first.drop()
    const away = await callTool(bb, thread.id, "bash", {
      command: "echo away > away.txt",
      machine: "attic",
    })
    expect(away.call.status).toBe("error")
    expect(away.call.output).toContain("attic is not connected")
    expect(existsSync(join(home, "away.txt"))).toBe(false)
    // The same token brings it back.
    const { closed } = await connect(polled.token!, home)
    const back = await callTool(bb, thread.id, "bash", { command: "echo back", machine: "attic" })
    expect(back.call.output).toContain("back")

    // Somebody who neither owns it nor runs its workspace cannot remove it.
    expect((await bb.request("maya", "DELETE", `/api/v1/machines/${machine.id}`)).status).toBe(404)
    await bb.api("sawyer", "DELETE", `/api/v1/machines/${machine.id}`)
    // The connection it had is closed from the server's side.
    expect(await closed).toBe(4001)
    // Its token admits nothing any more.
    expect(await bb.admitDaemon(connectRequest(polled.token!))).toBeUndefined()
    // A thread that still believes it has the computer is told plainly that it has not.
    const gone = await callTool(bb, thread.id, "bash", {
      command: "echo again > again.txt",
      machine: "attic",
    })
    expect(gone.call.status).toBe("error")
    // Worded one way by a thread that knew of it a moment ago, another by one that looks afresh.
    expect(gone.call.output).toMatch(/can no longer use "attic"|no machine called "attic"/)
    expect(existsSync(join(home, "again.txt"))).toBe(false)
  })

  it("gives a command's real result when the connection drops while it runs and comes back", async () => {
    const { home, polled } = await pair("porch")
    const first = await connect(polled.token!, home)
    const thread = await newThread(bb)
    const call = callTool(bb, thread.id, "bash", {
      command: "echo ran >> runs; sleep 1; echo built",
      machine: "porch",
    })
    await expect.poll(() => existsSync(join(home, "runs")), { timeout: 10_000 }).toBe(true)
    first.drop()
    // The daemon is back, as one that restarted: the command ran on without it.
    await new Promise((resolve) => setTimeout(resolve, 200))
    await connect(polled.token!, home)
    const ran = await call
    expect(ran.call.status).toBe("done")
    expect(ran.call.output).toContain("built")
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n")
  })

  it("waits for word that a command ended, with no call to the computer open meanwhile", async () => {
    const { home, polled } = await pair("garage")
    const daemon = await connect(polled.token!, home, false, { jobEnds: true })
    const thread = await newThread(bb)
    const ran = await callTool(bb, thread.id, "bash", {
      command: "echo begun; sleep 1.5; echo built",
      machine: "garage",
    })
    expect(ran.call.status).toBe("done")
    expect(ran.call.output).toContain("begun")
    expect(ran.call.output).toContain("built")
    const jobs = daemon.frames.filter((frame) => frame.t === "job")
    expect(jobs.map((frame) => frame.op)).toEqual(["start", "watch", "follow"])
    // Followed for a moment, then only told: no request waits on the command.
    expect(jobs.every((frame) => ((frame.waitMs as number | undefined) ?? 0) <= 300)).toBe(true)
  })

  it("is told at once when a command left running ends, not at its next look", async () => {
    const { home, polled } = await pair("attic")
    const daemon = await connect(polled.token!, home, false, { jobEnds: true })
    const thread = await newThread(bb)
    const started = await callTool(bb, thread.id, "bash", {
      command: "sleep 2; echo served",
      machine: "attic",
      run_in_background: true,
    })
    expect(started.call.output).toContain("Started in the background as b1")
    const began = Date.now()
    // Its next look would be minutes away: the end comes from the computer.
    await expect
      .poll(
        async () =>
          JSON.stringify(await bb.api("sawyer", "GET", `/api/v1/commands/${thread.id}`)).includes(
            '"status":"done"',
          ),
        { timeout: 10_000, interval: 100 },
      )
      .toBe(true)
    expect(Date.now() - began).toBeLessThan(4_000)
    const looks = daemon.frames.filter((frame) => frame.t === "job" && frame.op === "check")
    expect(looks.length).toBeLessThanOrEqual(2)
  })

  it("keeps a command whose computer stays away, and says so at once instead of waiting it out", async () => {
    const { home, polled } = await pair("shed")
    const first = await connect(polled.token!, home)
    const thread = await newThread(bb)
    const began = Date.now()
    const call = callTool(bb, thread.id, "bash", {
      command: "echo ran >> runs; sleep 2; echo built > built.txt; echo finished",
      machine: "shed",
    })
    await expect.poll(() => existsSync(join(home, "runs")), { timeout: 10_000 }).toBe(true)
    first.drop()
    const lost = await call
    expect(lost.call.status).toBe("error")
    expect(lost.call.output).toContain('The connection to "shed" was lost while the command ran')
    expect(lost.call.output).toContain(
      "The command may still be running there, so do not run it again",
    )
    expect(lost.call.output).toContain("background command b1")
    // Long before the minute it would have been waited for.
    expect(Date.now() - began).toBeLessThan(30_000)
    // It was not stopped: it ends on the computer, and once that is back its end is found.
    await expect.poll(() => existsSync(join(home, "built.txt")), { timeout: 10_000 }).toBe(true)
    await connect(polled.token!, home)
    const looked = await callTool(bb, thread.id, "background", {
      action: "output",
      id: "b1",
      wait_seconds: 5,
    })
    expect(looked.call.output).toContain("finished")
    expect(looked.call.output).toContain("b1 finished with exit code 0")
    expect(readFileSync(join(home, "runs"), "utf8")).toBe("ran\n")
  })

  it("changes nothing on a read-only computer", async () => {
    // Paired read-only: the app does not even ask.
    const locked = await pair("archive", { readOnly: true })
    expect(locked.machine.readOnly).toBe(true)
    await connect(locked.polled.token!, locked.home, true)
    writeFileSync(join(locked.home, "kept.txt"), "as it was\n")
    const thread = await newThread(bb)
    const read = await callTool(bb, thread.id, "read", { path: "kept.txt", machine: "archive" })
    expect(read.call.output).toContain("as it was")
    const write = await callTool(bb, thread.id, "write", {
      path: "new.txt",
      content: "x",
      machine: "archive",
    })
    expect(write.call.status).toBe("error")
    expect(write.call.output).toContain("archive is read-only")
    expect(existsSync(join(locked.home, "new.txt"))).toBe(false)

    // Made read-only on the computer after pairing: the app asks, and the daemon refuses.
    const tightened = await pair("vault")
    expect(tightened.machine.readOnly).toBe(false)
    await connect(tightened.polled.token!, tightened.home, true)
    const refused = await callTool(bb, thread.id, "write", {
      path: "new.txt",
      content: "x",
      machine: "vault",
    })
    expect(refused.call.status).toBe("error")
    expect(refused.call.output).toContain("read-only")
    expect(existsSync(join(tightened.home, "new.txt"))).toBe(false)
  })

  it("shows a computer as read-only when its daemon says it is, whatever was chosen at pairing", async () => {
    const listed = async (name: string) =>
      (await bb.api<{ machines: Machine[] }>("sawyer", "GET", "/api/v1/machines")).machines.find(
        (machine) => machine.name === name,
      )
    const made = await pair("ledger")
    expect((await listed("ledger"))?.readOnly).toBe(false)
    // The desktop app pairs as writable and is then switched to refuse writes.
    const first = await connect(made.polled.token!, made.home, true)
    expect(await listed("ledger")).toMatchObject({ online: true, readOnly: true })
    // The switch is lifted: the daemon connects again and says so.
    first.drop()
    await connect(made.polled.token!, made.home, false)
    expect(await listed("ledger")).toMatchObject({ online: true, readOnly: false })
  })

  it("moves a paired computer to another workspace of its owner's, unshared", async () => {
    await bb.person("maya")
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Movers",
    })
    const theirs = await bb.api<{ id: string }>("maya", "POST", "/api/v1/workspaces", {
      name: "Not Sawyer's",
    })
    const made = await pair("rover", { shared: true })
    expect(made.machine.shared).toBe(true)
    const patch = (user: string, body: object) =>
      bb.request(user, "PATCH", `/api/v1/machines/${made.machine.id}`, body)
    // Not to a workspace its owner is not in, and not by anyone else.
    expect((await patch("sawyer", { workspaceId: theirs.id })).status).toBe(404)
    expect((await patch("maya", { workspaceId: theirs.id })).status).toBe(404)
    const moved = await patch("sawyer", { workspaceId: team.id })
    expect(moved.status).toBe(200)
    expect(await moved.json()).toMatchObject({ name: "rover", workspaceId: team.id, shared: false })
    // It is its owner's alone there until they share it again.
    expect((await patch("sawyer", { shared: true })).status).toBe(200)
  })
})
