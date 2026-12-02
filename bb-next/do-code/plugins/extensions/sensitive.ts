import { grantsModels, type Manifest } from "@do-code/plugin"

/**
 * What a plugin's manifest asks for that reaches beyond the sandbox, in words: one reason for
 * each. An empty list means it asks for nothing sensitive. That is half of what lets the agent
 * that wrote it install it for its thread's owner; the other half is that it really is
 * sandboxed where it is installed, and `whyAPersonIsAsked` below is the rule with both.
 *
 * The rule is the owner's: it runs sandboxed, and asks for no network and no secrets. Three
 * more grants are counted with those, since each is a way out of the sandbox by another door:
 * commands on a machine, the messages sent to the model, and the workspace's model budget.
 * Everything else a manifest may state (tools, sections, pages, files on the thread's machine,
 * threads, storage) is held by the sandbox and needs no click.
 */
export function asksForNothingSensitive(
  manifest: Pick<Manifest, "runtime" | "permissions">,
): string[] {
  const asked = manifest.permissions ?? {}
  const reasons: string[] = []
  if (manifest.runtime === "node") {
    reasons.push("it needs Node, so it cannot run sandboxed")
  }
  const hosts = (asked.egress ?? []).map((host) =>
    typeof host === "string" ? host : `the host typed into the setting "${host.fromSetting}"`,
  )
  if (hosts.length > 0) reasons.push(`it reaches the network: ${hosts.join(", ")}`)
  const secrets = Object.entries(asked.secrets ?? {}).map(
    ([name, use]) => `${name} (sent to ${use.host})`,
  )
  if (secrets.length > 0) reasons.push(`it asks for secrets: ${secrets.join(", ")}`)
  if (asked.computer === "exec") {
    reasons.push("it runs commands on the machines a thread may use")
  }
  if (asked.context === "read") reasons.push("it reads the messages sent to the model")
  if (asked.context === "rewrite") reasons.push("it may rewrite the messages sent to the model")
  // On any tier: even the cheapest is the workspace's money.
  if (grantsModels(asked)) reasons.push("it spends the workspace's model budget")
  return reasons
}

/** The reason given where a plugin's code would run in the server's own process. */
export const NOT_ISOLATED =
  "it has code, and this server runs a plugin's code in its own process, not in a sandbox"

/**
 * Why an agent may not install what it wrote for its thread's owner without that person's
 * click. An empty list means it may. This is the whole of the owner's rule, "as long as it
 * runs sandboxed and asks for no network and no secrets", and both halves have to be true of
 * the deployment it is installed on, not only of what the manifest says:
 *
 * 1. It asks for nothing sensitive (`asksForNothingSensitive`, above), and
 * 2. it really runs sandboxed, which is so in exactly two cases:
 *    (i) the deployment's `installed.isolate` provider states that it isolates
 *        (`runsIsolated`): Cloudflare's Dynamic Worker, or Node with
 *        `DOCODE_PLUGIN_ISOLATE=workerd`. A provider that does not say so, Node's default
 *        `process` among them, is taken to run code in the server itself; or
 *    (ii) the plugin has no code at all, so there is nothing to sandbox.
 *
 * "Code" is the bundle's server part (`bundle.code`), and nothing else: the one module in
 * which a plugin's tool handlers, hooks, wraps, operations, routes, event listeners and
 * computed prompt sections all live, and the only thing of a plugin the server ever executes.
 * A server part that is there counts even if it is empty or the manifest states nothing for it
 * to do. What is left of a plugin without one is its manifest (static prompt sections, themes,
 * the list of pages), its pages, which are shown in the browser's sandboxed frame and never
 * run in the server, and its skills, which are files the agent reads. A manifest that states
 * tools, hooks or computed sections with no server part is refused before it gets here, and
 * anything else it states that would need code is answered "has no code to run".
 */
export function whyAPersonIsAsked(
  bundle: { manifest: Pick<Manifest, "runtime" | "permissions">; code?: string },
  isolated: boolean,
): string[] {
  const reasons = asksForNothingSensitive(bundle.manifest)
  if (bundle.code !== undefined && !isolated) reasons.unshift(NOT_ISOLATED)
  return reasons
}
