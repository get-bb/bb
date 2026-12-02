// The Worker was once uploaded minified, with names kept, and may be again (`wrangler.jsonc`
// does not minify it today): the bundler wraps every function in a helper that names it, and
// the minifier gives that helper a short name of its own. An installed plugin's isolate is given the guest as source text, read off the bundled
// function, so that text calls the helper by whatever it was renamed to. This bundles the
// guest as wrangler does, with the esbuild wrangler itself uses, and loads the text it gives
// as the module an isolate would.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, describe, expect, it } from "vitest"

type Esbuild = {
  build(options: Record<string, unknown>): Promise<{ outputFiles: { text: string }[] }>
}
const require = createRequire(import.meta.url)
const esbuild = createRequire(require.resolve("wrangler/package.json"))("esbuild") as Esbuild
const guest = fileURLToPath(new URL("../../../packages/isolate/src/guest.ts", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "docode-guest-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The guest's source text as a Worker bundled this way would hand it to an isolate. */
async function sourceFrom(options: Record<string, unknown>, name: string): Promise<string> {
  const built = await esbuild.build({ entryPoints: [guest], bundle: true, format: "esm", write: false, ...options })
  const bundle = join(dir, `${name}-bundle.mjs`)
  writeFileSync(bundle, built.outputFiles[0]!.text)
  const { guestModuleSource } = (await import(pathToFileURL(bundle).href)) as { guestModuleSource(): string }
  return guestModuleSource()
}

describe("the guest's source text, from a bundled Worker", () => {
  it.each([
    { name: "minified", options: { minify: true, keepNames: true } },
    { name: "named", options: { keepNames: true } },
    { name: "plain", options: {} },
  ])("is a module that loads and makes a guest when the Worker is $name", async ({ name, options }) => {
    const source = await sourceFrom(options, name)
    const module = join(dir, `${name}-guest.mjs`)
    writeFileSync(module, source)
    const { createGuest } = (await import(pathToFileURL(module).href)) as { createGuest(plugin: unknown): { invoke: unknown } }
    // Making the guest runs the function's first lines, where the helper is first called.
    expect(typeof createGuest(() => {}).invoke).toBe("function")
  })
})
