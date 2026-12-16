import type { RoutingHub } from "../../../plugins/account-pool/src/retry-routing.js";
export const hub: RoutingHub = {
  async retryAvailability(provider, family) {
    if (provider === "claude" && family === "sonnet")
      return { kind: "blocked", retryAt: Date.now() + 3600000 };
    if (provider === "codex" && family === "other")
      return { kind: "unavailable", reason: "reset-unknown" };
    throw Error("Unexpected account route");
  },
};
