import type { BbPluginApi } from "@get-bb/plugin-sdk";
export default function installed(bb: BbPluginApi) {
  const observe: unknown = Reflect.get(globalThis, "__bbTestV1Skills");
  if (typeof observe !== "function") throw Error("Missing V1 observer");
  observe(bb.sdk.skills);
}
