import { definePlugin } from "@do-code/plugin"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import type { ContainerNamespaceLike } from "@do-code/sandbox/cloudflare"
import { createContainerLinkClass } from "@do-code/sandbox/cloudflare/object"
import { CONTAINERS_BINDING, cloudflareConnector } from "./containers.ts"
import { machines } from "../machines/contract.ts"
import { readCloudflareConfig } from "./config.ts"

/**
 * One Durable Object per sandbox on Cloudflare Containers. Its container runs from when the
 * sandbox is started until it is stopped. The Worker exports this class, and it does nothing
 * until wrangler.jsonc binds it and gives it a `containers` entry.
 */
export const SandboxObject = createContainerLinkClass<Record<string, string | undefined>>({
  config: (env) => {
    const { image, instance } = readCloudflareConfig(env)
    return {
      ...(image === undefined ? {} : { image }),
      ...(instance === undefined ? {} : { instance }),
    }
  },
})

/**
 * The connector only a Cloudflare deployment can provide: sandboxes on Cloudflare Containers,
 * reached through the binding of `SandboxObject`. Loaded after the machines plugin, by the
 * Workers entry alone. Without the binding the connector is still there, to say what it lacks.
 */
export const cloudflareMachinesPlugin = definePlugin({
  manifest: {
    id: "machines-cloudflare",
    name: "Machines on Cloudflare",
    description: "Sandboxes on Cloudflare Containers.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const bindings = bb.env as unknown as Record<string, ContainerNamespaceLike | undefined>
    bb.add(machines.connector, cloudflareConnector(bb.env, bindings[CONTAINERS_BINDING]))
  },
})
