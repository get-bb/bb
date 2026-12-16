import { defineService, local } from "./contract.js";
import type { HostProvider } from "./providers.js";
import type { ServerBridgeFactory } from "./server-bridge.js";
export type {
  ServerBridge,
  ServerBridgeHost,
  ServerBridgeFactory,
} from "./server-bridge.js";
export type ServerProvider = Omit<
  HostProvider,
  | "nativeSkillRoots"
  | "nativeCommandRoots"
  | "resolvesNativeRoots"
  | "env"
  | "bridgeOptions"
> & {
  bridge: ServerBridgeFactory;
};
export const ServerProviders = defineService("providers/server", {
  register: local<(declaration: ServerProvider) => { dispose(): void }>(),
});
