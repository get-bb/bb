import { containerLink, type ContainerNamespaceLike } from "@do-code/sandbox/cloudflare"
import { readConfig } from "@do-code/server"
import type { ProvisionedConnector } from "../machines/connector.ts"
import { LINKED_SANDBOX } from "../machines/providers.ts"
import { readCloudflareConfig } from "./config.ts"

/** The Durable Object binding the sandboxes' objects are reached through. */
export const CONTAINERS_BINDING = "SANDBOX"

/**
 * Cloudflare Containers with the daemon in it: a Linux machine that belongs to a Durable Object
 * of the deployment's own, so there is no key and no other service. It exists only where the
 * Worker is given the binding, and it needs an image with node and curl, and a server the
 * machine can reach.
 *
 * A stopped machine keeps its disk: a snapshot is taken when it stops and the next start
 * begins from it. Programs left running are not kept. Nothing here has been run against
 * Cloudflare; see `LinkedContainer` for what the object does.
 */
export function cloudflareConnector(
  env: Record<string, string | undefined>,
  namespace: ContainerNamespaceLike | undefined,
): ProvisionedConnector {
  const config = readConfig(env)
  const cloudflare = readCloudflareConfig(env)
  const containers = () => {
    if (namespace === undefined) {
      throw new Error(`Cloudflare Containers needs the ${CONTAINERS_BINDING} binding`)
    }
    return containerLink({ namespace })
  }
  return {
    id: "cloudflare",
    label: "Cloudflare sandbox",
    description:
      "A full Linux machine on Cloudflare Containers, started for whoever asks and reached through the daemon it runs. Its files are saved when it stops and are there when it starts again; programs left running are not.",
    traits: LINKED_SANDBOX,
    lacks: () =>
      namespace === undefined
        ? `needs the ${CONTAINERS_BINDING} binding and its \`containers\` entry in wrangler.jsonc`
        : cloudflare.image === undefined
          ? "needs DOCODE_CLOUDFLARE_IMAGE, an image with node and curl in it"
          : config.baseUrl === undefined
            ? "needs DOCODE_BASE_URL, the address its daemon dials"
            : config.sandboxNetwork
              ? undefined
              : "needs DOCODE_SANDBOX_NETWORK on, since its daemon dials the server",
    create: async (spec) => containers().create(spec),
    start: async (externalId, boot) => containers().start(externalId, boot),
    stop: async (externalId) => containers().stop(externalId),
    destroy: async (externalId) => containers().destroy(externalId),
    status: async (externalId) => containers().status(externalId),
  }
}
