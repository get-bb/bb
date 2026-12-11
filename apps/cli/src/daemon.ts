import { fetchLocalHostId as fetchSdkLocalHostId } from "@bb/sdk/node";

let cachedHostId: string | null | undefined;

export async function findLocalHostId(): Promise<string | null> {
  if (cachedHostId === undefined) {
    cachedHostId = await fetchSdkLocalHostId();
  }
  return cachedHostId;
}

export async function resolveLocalHostId(): Promise<string> {
  const hostId = await findLocalHostId();
  if (!hostId) {
    throw new Error("Cannot reach local host daemon. Is it running?");
  }
  return hostId;
}
