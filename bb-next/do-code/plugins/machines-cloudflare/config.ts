/** What the Cloudflare connector is made with, from the deployment's environment. */
export type CloudflareConfig = {
  /** The image a sandbox's container runs: it needs node and curl. */
  readonly image: string | undefined
  /** The instance type its containers get. */
  readonly instance: string | undefined
}

export function readCloudflareConfig(env: Record<string, unknown>): CloudflareConfig {
  const optional = (name: string) => {
    const value = env[name]
    return typeof value === "string" && value !== "" ? value : undefined
  }
  return {
    image: optional("DOCODE_CLOUDFLARE_IMAGE"),
    instance: optional("DOCODE_CLOUDFLARE_INSTANCE"),
  }
}
