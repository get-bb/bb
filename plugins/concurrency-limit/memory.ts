export interface HostMemory {
  readonly totalBytes: number;
  readonly availableBytes: number;
}

const BYTES_PER_GB = 1024 ** 3;
const RECLAIMABLE_PAGE_KINDS = ["free", "inactive", "speculative"] as const;

export function parseVmStatAvailableBytes(raw: string): number | null {
  const pageSize = /page size of (\d+) bytes/u.exec(raw)?.[1];
  if (pageSize === undefined) return null;
  let pages = 0;
  for (const kind of RECLAIMABLE_PAGE_KINDS) {
    const count = new RegExp(`^Pages ${kind}:\\s+(\\d+)\\.?$`, "mu").exec(
      raw,
    )?.[1];
    if (count === undefined) return null;
    pages += Number(count);
  }
  return pages * Number(pageSize);
}

export function hostMemory(
  totalBytes: number,
  availableBytes: number | null,
): HostMemory | null {
  if (availableBytes === null || totalBytes <= 0) return null;
  return {
    totalBytes,
    availableBytes: Math.min(Math.max(availableBytes, 0), totalBytes),
  };
}

function formatGigabytes(bytes: number): string {
  const value = bytes / BYTES_PER_GB;
  return value >= 10 || Number.isInteger(value)
    ? String(Math.round(value))
    : value.toFixed(1);
}

export function formatHostMemory(memory: HostMemory): string {
  return `${formatGigabytes(memory.availableBytes)} of ${formatGigabytes(memory.totalBytes)} GB memory available`;
}
