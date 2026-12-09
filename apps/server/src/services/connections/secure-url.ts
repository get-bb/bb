import { isLoopbackHostname } from "@bb/config/loopback";

export const INSECURE_WORKSPACE_URL_MESSAGE =
  "Workspace connections need HTTPS. Reach the other bb through bb Connect, Tailscale Serve or your own HTTPS address; plain http works only on this machine's loopback.";

export function isSecureWorkspaceUrl(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isLoopbackHostname(url.hostname);
}

const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/gu;

export function stripBidiControls(value: string): string {
  return value.replace(BIDI_CONTROLS, "");
}
