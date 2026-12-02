import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { DataDirectoryLocked, lockDataDirectory } from "../src/node/lock.ts"

const made: string[] = []
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), "docode-lock-"))
  made.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("a data directory's lock", () => {
  it("is refused while it is held, with who holds it, and free again once let go", () => {
    const dir = directory()
    const held = lockDataDirectory(dir, "the first server")
    let refusal: unknown
    try {
      lockDataDirectory(dir)
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(DataDirectoryLocked)
    expect((refusal as DataDirectoryLocked).holder).toMatchObject({
      pid: process.pid,
      what: "the first server",
    })
    expect((refusal as Error).message).toContain(`process ${process.pid}`)
    held.release()
    held.release()
    lockDataDirectory(dir).release()
  })

  it("is let go by a process that is killed, with nothing left to clear", async () => {
    const dir = directory()
    const lock = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "node", "lock.ts")
    const child = spawn(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        "--input-type=module",
        "--eval",
        `const { lockDataDirectory } = await import(${JSON.stringify(lock)})
         lockDataDirectory(${JSON.stringify(dir)}, "a child")
         console.log("held")
         setInterval(() => {}, 1000)`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    )
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once("data", () => resolve())
        child.once("exit", (code) => reject(new Error(`the child exited with ${code}`)))
      })
      expect(() => lockDataDirectory(dir)).toThrow(DataDirectoryLocked)
      const gone = new Promise((resolve) => child.once("exit", resolve))
      child.kill("SIGKILL")
      await gone
      lockDataDirectory(dir).release()
    } finally {
      child.kill("SIGKILL")
    }
  })
})
