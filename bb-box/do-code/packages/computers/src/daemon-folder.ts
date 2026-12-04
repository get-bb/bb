/**
 * Where bb box's program keeps itself on a computer: one folder per bb box it is paired with,
 * `~/.bb-box/daemon/<host>-<port>/` (its program, config, jobs, log and audit). Nothing of it is
 * under `~/.do-code`, Do Code's own daemon's folder, which a computer may well have too. The
 * daemon finds its folder from the server it is given; Machines writes the same folder into the
 * install line it serves, and names the service by the same key.
 */

/** The folders, from the home, under which each bb box's program has its own. */
export const DAEMONS_FOLDER = [".bb-box", "daemon"] as const;

/**
 * A server's own folder name: its host and port (`bb.example.com-443`, `127.0.0.1-4500`). Only
 * letters, digits, dots, dashes and underscores, so it is a file name and a service name too.
 */
export function daemonFolderName(server: string): string {
  const url = new URL(server);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/[^a-z0-9.-]/g, "_");
  return `${host}-${port}`;
}
