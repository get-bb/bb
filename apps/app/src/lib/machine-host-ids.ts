import type { Host } from "@bb/domain";

export type FileLinkMachine = Pick<Host, "id" | "name">;

export function resolveMachineHostId(
  hosts: readonly FileLinkMachine[],
  machine: string,
): string | null {
  const name = machine.toLowerCase();
  const byId = hosts.find((host) => host.id.toLowerCase() === name);
  if (byId !== undefined) return byId.id;
  const named = hosts.filter((host) => host.name.toLowerCase() === name);
  return named.length === 1 ? (named[0]?.id ?? null) : null;
}
