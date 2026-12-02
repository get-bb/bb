// The Worker's routing: a preview's own host name goes to the machine's port, the API and the
// gateway's files to the deployment, and the rest is the web app's static files. The web app
// (its page: `@do-code/client/page`) reaches this Worker as the person does: the gateway's
// operations and sockets. See DESIGN.md, "On Cloudflare".
import { previewAddress, previewIdOf, VIA_PREVIEW_HEADER, type Deployment } from "@do-code/server"
import { isFrozen, type Env } from "@do-code/server/cloudflare"
import { exportDoor, forward, frozenAnswer } from "@do-code/server/moving"

/** The built web app, where `assets` is configured in wrangler.jsonc. */
type AssetBindings = { ASSETS?: Fetcher }

/** Paths that are never a page of the app. */
const BACKEND_PREFIXES = ["/api", "/oauth", "/.well-known", "/mcp"]
const isBackendPath = (pathname: string) =>
  BACKEND_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
/** The daemon and its installer are the gateway's to serve, though they sit beside the app's files. */
const isGatewayFile = (pathname: string) => pathname === "/daemon.js" || pathname === "/install.sh"

export function createCloudflareRoutes(options: { deployment(env: Env): Deployment }) {
  return async (request: Request, env: Env): Promise<Response> => {
    // The move to a server of its own (`moving.ts`). The door answers whoever holds the
    // deployment's secret, frozen or not. A deployment that was moved passes everything else on
    // to where its data is; one that is frozen for the move refuses everything else, retryably.
    const exported = await exportDoor(request, env)
    if (exported !== undefined) return exported
    const moved = env.DOCODE_FORWARD_TO ?? ""
    if (moved !== "") return forward(request, moved)
    if (isFrozen(env)) return frozenAnswer()

    const deployment = options.deployment(env)
    const url = new URL(request.url)
    // Previews have host names of their own: whatever the path, a request to one is for a
    // machine's port and never for the app or its files. So is what a preview fetched back.
    const preview =
      previewIdOf(previewAddress(env), url.hostname) !== undefined ||
      request.headers.get(VIA_PREVIEW_HEADER) !== null
    if (preview) return deployment.fetch(request)
    if (isBackendPath(url.pathname) || isGatewayFile(url.pathname)) return deployment.fetch(request)

    // A page or a file of the web app. The platform serves most of these before the Worker
    // runs (`run_worker_first` in wrangler.jsonc); what still arrives is asked of it here.
    const assets = (env as unknown as AssetBindings).ASSETS
    if (assets !== undefined) return assets.fetch(request)
    if (url.pathname === "/") {
      return new Response("Do Code: the API is served under /api. No web app is built.\n", {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" },
      })
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } })
  }
}
