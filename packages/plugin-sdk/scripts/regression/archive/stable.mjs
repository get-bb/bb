import {
  defineRpcContract,
  experimental_defineHostEntry,
} from "@get-bb/plugin-sdk";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { schema } from "./wire.mjs";

const contract = defineRpcContract({ echo: schema });
export function activate(bb, record) {
  bb.onInstall(() => record("install"));
  bb.onDispose(() => record("dispose"));
  bb.rpc.register(contract, { echo: async (input) => input });
}
export const app = definePluginApp((builder) => {
  builder.slots.messageAction({
    id: "echo",
    title: "Echo",
    icon: "Zap",
    run: () => {},
  });
});
export function worker(stop) {
  return experimental_defineHostEntry({
    contract,
    handlers: { echo: async (input) => input },
    dispose: stop,
  });
}
