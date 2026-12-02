import { definePlugin } from "@do-code/plugin"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { modalSandbox } from "@do-code/sandbox/modal"
import { type Config, readConfig } from "@do-code/server"
import type { MachineConnector } from "../machines/connector.ts"
import { machines } from "../machines/contract.ts"
import { DIRECT_SANDBOX } from "../machines/providers.ts"
import { type ModalConfig, readModalConfig } from "./config.ts"

/**
 * Machines from Modal, driven through Modal's SDK. The SDK needs Node, so this is loaded by the
 * Node entry alone, after the machines plugin, and nothing here is in the bundle a Worker runs.
 */
export const modalMachinesPlugin = definePlugin({
  manifest: {
    id: "machines-modal",
    name: "Machines from Modal",
    description: "Sandboxes from Modal, driven through its SDK.",
    runtime: "node",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    bb.add(machines.connector, modalConnector(readConfig(bb.env), readModalConfig(bb.env)))
  },
})

export function modalConnector(config: Config, modal: ModalConfig): MachineConnector {
  return {
    id: "modal",
    label: "Modal",
    description:
      "A full Linux machine from Modal, with real programs. It stops when idle and starts again when needed.",
    traits: DIRECT_SANDBOX,
    realPrograms: true,
    lacks: () =>
      modal.tokenId === undefined || modal.tokenSecret === undefined
        ? "needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET"
        : undefined,
    open: (key) => {
      const { tokenId, tokenSecret, app, image, environment } = modal
      if (tokenId === undefined || tokenSecret === undefined) return undefined
      return modalSandbox({
        id: key,
        tokenId,
        tokenSecret,
        app,
        image,
        environment,
        network: config.sandboxNetwork,
      })
    },
  }
}
