import { fetchLocalHostId as fetchSdkLocalHostId } from "@bb/sdk/node";

let cachedHostId: string | null | undefined;

export const LOCAL_HOST_ID_TIMEOUT_MS = 1_500;

export async function findLocalHostId(): Promise<string | null> {
  if (cachedHostId === undefined) {
    cachedHostId = await fetchSdkLocalHostId({
      timeoutMs: LOCAL_HOST_ID_TIMEOUT_MS,
    });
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
