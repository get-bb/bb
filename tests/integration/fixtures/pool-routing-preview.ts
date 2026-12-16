import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerRetryRouting } from "../../../plugins/account-pool/src/retry-registration.js";
import { hub } from "./pool-hub.js";
export default function routing(bb: BbPluginApi) {
  registerRetryRouting(bb, hub);
}
