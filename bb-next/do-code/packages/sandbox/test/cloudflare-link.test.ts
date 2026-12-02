import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  type ContainerNamespaceLike,
  containerLink,
  LinkedContainer,
} from "../src/cloudflare/index.ts"
import { fakeContainer, fakeStore } from "./fake-container.ts"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Stands in for the daemon: says what it was started with, then stays, as a daemon does. */
const boot = {
  command: 'echo "$DOCODE_SERVER $DOCODE_ENROLL_TOKEN ${HOME:+has-home}"; exec sleep 30',
  env: { DOCODE_SERVER: "https://code.example.com", DOCODE_ENROLL_TOKEN: "docodee_it's" },
}
const second = { ...boot, env: { ...boot.env, DOCODE_ENROLL_TOKEN: "docodee_second" } }

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** The binding, with an object behind every name that is asked for, as the platform has. */
function world(options: { configured?: boolean } = {}) {
  const clock = { now: 1_000_000 }
  const made = () => {
    const fake = fakeContainer()
    cleanups.push(fake.cleanup)
    const storage = fakeStore()
    const disk = dirname(fake.home)
    const log = join(disk, "daemon.log")
    const machine = new LinkedContainer(
      () => (options.configured === false ? undefined : fake.container),
      storage.store,
      { image: "custom", instance: "standard-1", log },
      () => clock.now,
    )
    return { fake, storage, disk, log, machine }
  }
  const objects = new Map<string, ReturnType<typeof made>>()
  const object = (name: string) => {
    if (!objects.has(name)) objects.set(name, made())
    return objects.get(name)!
  }
  const namespace: ContainerNamespaceLike<string> = {
    idFromName: (name) => name,
    get: (name) => ({ fetch: (request) => object(name).machine.fetch(request) }),
  }
  /** Let time pass and run each alarm that is due, as the runtime would. */
  const advance = async (ms: number) => {
    clock.now += ms
    for (const { storage, machine } of objects.values()) {
      if (storage.alarm !== null && storage.alarm <= clock.now) {
        storage.takeAlarm()
        await machine.alarm()
      }
    }
  }
  return { link: containerLink({ namespace }), objects, object, clock, advance }
}

/** What the daemon last said it was started with, once it has said it. */
const booted = (log: string) =>
  vi.waitFor(() => {
    const said = readFileSync(log, "utf8")
    expect(said).not.toBe("")
    return said
  })
const daemonPid = (log: string) => Number(readFileSync(`${log}.pid`, "utf8"))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe("Cloudflare Containers with the daemon in it", () => {
  it("makes a machine from the image and starts the daemon with the boot command and its environment", async () => {
    const { link, objects, object } = world()
    const { externalId } = await link.create({ name: "Sandbox abc", boot })
    expect(externalId).toMatch(/^sandbox-abc-[0-9a-f]{8}$/)
    expect([...objects.keys()]).toEqual([externalId])

    const { fake, log, storage } = object(externalId)
    expect(fake.state.starts).toEqual([
      {
        image: "registry.example/custom@sha256:abc",
        entrypoint: ["sleep", "infinity"],
        enableInternet: true,
        instance: "standard-1",
      },
    ])
    // The token as it was given, quote and all, and a home directory for `$HOME` to mean.
    expect(await booted(log)).toBe("https://code.example.com docodee_it's has-home\n")
    expect(alive(daemonPid(log))).toBe(true)
    expect(await link.status(externalId)).toBe("running")
    // Kept alive between checks, and checked.
    expect(fake.state.inactivityTimeouts.at(-1)).toBe(5 * MINUTE)
    expect(storage.alarm).not.toBe(null)
  })

  it("reaches the same machine by the same id, and a machine of its own for every one made", async () => {
    const { link, objects, object } = world()
    const first = await link.create({ name: "sandbox", boot })
    const other = await link.create({ name: "sandbox", boot })
    expect(other.externalId).not.toBe(first.externalId)
    expect(objects.size).toBe(2)

    await link.stop(first.externalId)
    expect(await link.status(first.externalId)).toBe("stopped")
    expect(await link.status(other.externalId)).toBe("running")
    expect(object(first.externalId).fake.state.destroyed).toEqual(["stopped"])
    expect(object(other.externalId).fake.state.destroyed).toEqual([])
    // Nothing was asked of any object but those two.
    expect(objects.size).toBe(2)
  })

  it("saves the disk when it stops, and starts from it with a fresh boot", async () => {
    const { link, object } = world()
    const { externalId } = await link.create({ name: "sandbox", boot })
    const { fake, disk, log } = object(externalId)
    await booted(log)
    writeFileSync(join(disk, "work.txt"), "kept")

    await link.stop(externalId)
    expect(await link.status(externalId)).toBe("stopped")
    expect(existsSync(disk)).toBe(false)
    // Stopping what is stopped asks nothing of the platform.
    await link.stop(externalId)
    expect(fake.snapshots.size).toBe(1)

    await link.start(externalId, second)
    expect(await link.status(externalId)).toBe("running")
    expect(fake.state.starts.at(-1)).toMatchObject({ containerSnapshot: { id: "snap-1" } })
    expect(readFileSync(join(disk, "work.txt"), "utf8")).toBe("kept")
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toContain("docodee_second"))
  })

  it("stops the daemon before it when one is started in a machine that is running", async () => {
    const { link, object } = world()
    const { externalId } = await link.create({ name: "sandbox", boot })
    const { fake, log } = object(externalId)
    await booted(log)
    const before = daemonPid(log)

    await link.start(externalId, second)
    expect(fake.state.starts).toHaveLength(1)
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toContain("docodee_second"))
    await vi.waitFor(() => expect(alive(before)).toBe(false))
    expect(alive(daemonPid(log))).toBe(true)
  })

  it("destroys a machine, and one that is gone is missing and no error to destroy", async () => {
    const { link, object } = world()
    const { externalId } = await link.create({ name: "sandbox", boot })
    await link.destroy(externalId)
    expect(await link.status(externalId)).toBe("missing")
    expect(object(externalId).fake.state.running).toBe(false)
    await link.destroy(externalId)
    await link.stop(externalId)
    await expect(link.start(externalId, boot)).rejects.toThrow("no longer has this machine")

    expect(await link.status("never-made")).toBe("missing")
    await link.destroy("never-made")
  })

  it("leaves nothing behind when a machine cannot be made, and says why", async () => {
    const { link, objects } = world({ configured: false })
    await expect(link.create({ name: "sandbox", boot })).rejects.toThrow("no container configured")
    const [externalId] = [...objects.keys()]
    expect(await link.status(externalId!)).toBe("missing")
  })

  it("keeps a running machine from being stopped by the platform, and saves it now and then", async () => {
    const { link, object, advance } = world()
    const { externalId } = await link.create({ name: "sandbox", boot })
    const { fake, disk, log } = object(externalId)
    await booted(log)

    await advance(MINUTE)
    expect(fake.state.inactivityTimeouts).toHaveLength(2)
    expect(fake.snapshots.size).toBe(0)

    writeFileSync(join(disk, "work.txt"), "checkpointed")
    for (let minute = 0; minute < 14; minute++) await advance(MINUTE)
    expect(fake.snapshots.size).toBe(1)
    writeFileSync(join(disk, "late.txt"), "after the checkpoint")

    // The platform stops the machine by itself. What the last checkpoint held comes back.
    fake.stop()
    expect(await link.status(externalId)).toBe("stopped")
    await link.start(externalId, second)
    expect(readFileSync(join(disk, "work.txt"), "utf8")).toBe("checkpointed")
    expect(existsSync(join(disk, "late.txt"))).toBe(false)
  })

  it("restores and saves a stopped machine again before its snapshot expires", async () => {
    const { link, object, advance } = world()
    const { externalId } = await link.create({ name: "sandbox", boot })
    const { fake, disk, log, storage } = object(externalId)
    await booted(log)
    writeFileSync(join(disk, "work.txt"), "kept")
    await link.stop(externalId)

    await advance(21 * DAY)
    expect(fake.snapshots.size).toBe(2)
    expect(storage.values.get("snapshotId")).toBe("snap-2")
    expect(await link.status(externalId)).toBe("stopped")
    // No daemon was started for it: nobody asked for the machine.
    expect(fake.state.destroyed).toEqual(["stopped", "refreshed"])

    await link.start(externalId, second)
    expect(readFileSync(join(disk, "work.txt"), "utf8")).toBe("kept")
    // Checked every minute again, and not in twenty days.
    expect(storage.alarm).toBe(1_000_000 + 21 * DAY + MINUTE)
  })
})
