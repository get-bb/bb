import { cloudflareBuiltinPlugins } from "@do-code/builtin-plugins/cloudflare"
import { definePlugin, type ServerApi } from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import { createCloudflareEntry, type Env } from "@do-code/server/cloudflare"
import { createCloudflareRoutes } from "../../src/routes.cloudflare.ts"

/**
 * The deployment as it runs on Cloudflare, with a sign-in that takes a header's word, or a
 * cookie's: a page's front calls the gateway as a person with the page's cookie.
 */
/** A tool whose call never ends and does not listen for being stopped, for a run to hang on. */
const stuck = definePlugin({
  manifest: { id: "stuck", name: "stuck", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "hang",
          description: "Never answers, and does not listen for being stopped",
          parameters: Type.Object({}),
          execute: () => new Promise<never>(() => {}),
        }),
        defineTool({
          name: "quick",
          description: "Answers at once",
          parameters: Type.Object({}),
          execute: async () => ({ output: [{ type: "text" as const, text: "quick answer" }] }),
        }),
      ],
    })
  },
})

const entry = createCloudflareEntry({
  plugins: [...cloudflareBuiltinPlugins, stuck],
  authenticate: async (request) => {
    const cookie = /(?:^|;\s*)test-user=([a-z]+)/.exec(request.headers.get("cookie") ?? "")
    const id = request.headers.get("x-test-user") ?? cookie?.[1]
    if (id === null || id === undefined) return undefined
    return { id, name: id[0]!.toUpperCase() + id.slice(1), email: `${id}@example.com` }
  },
})

const routes = createCloudflareRoutes({ deployment: entry.deployment })

/**
 * Each thread object's own storage, by the thread's name: a test reads a thread's wake-up from it
 * at a moment of its choosing, from inside whatever the object is doing then.
 */
export const storages: Map<string, DurableObjectStorage> = ((
  globalThis as { __threadStorages?: Map<string, DurableObjectStorage> }
).__threadStorages ??= new Map())
export class ThreadObject extends entry.ThreadObject {
  override fetch(request: Request): Promise<Response> {
    storages.set(request.headers.get("x-docode-actor-name") ?? "", this.ctx.storage)
    return super.fetch(request)
  }
}
export const WorkspaceObject = entry.WorkspaceObject
export const ComputerObject = entry.ComputerObject
export { SandboxObject } from "@do-code/builtin-plugins/cloudflare"

export default {
  fetch: (request, env) => routes(request, env),
} satisfies ExportedHandler<Env>
