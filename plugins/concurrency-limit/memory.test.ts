import { describe, expect, it } from "vitest";
import {
  formatHostMemory,
  hostMemory,
  parseVmStatAvailableBytes,
} from "./memory.js";

const GIB = 1024 ** 3;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    47300.
Pages active:                                 368924.
Pages inactive:                               356019.
Pages speculative:                             32943.
Pages throttled:                                   0.
Pages wired down:                             151529.
Pages purgeable:                                1129.
`;

describe("parseVmStatAvailableBytes", () => {
  it("counts free, inactive, and speculative pages", () => {
    expect(parseVmStatAvailableBytes(VM_STAT)).toBe(
      (47300 + 356019 + 32943) * 16384,
    );
  });

  it("returns null when the page size or a page count is missing", () => {
    expect(
      parseVmStatAvailableBytes(VM_STAT.replace(/page size of \d+/u, "")),
    ).toBeNull();
    expect(
      parseVmStatAvailableBytes(VM_STAT.replace(/^Pages inactive:.*$/mu, "")),
    ).toBeNull();
    expect(parseVmStatAvailableBytes("")).toBeNull();
  });
});

describe("hostMemory", () => {
  it("keeps the available amount within the total", () => {
    expect(hostMemory(8 * GIB, 3 * GIB)).toEqual({
      totalBytes: 8 * GIB,
      availableBytes: 3 * GIB,
    });
    expect(hostMemory(8 * GIB, 9 * GIB)).toEqual({
      totalBytes: 8 * GIB,
      availableBytes: 8 * GIB,
    });
  });

  it("returns null when the available amount is unknown", () => {
    expect(hostMemory(8 * GIB, null)).toBeNull();
    expect(hostMemory(0, 1)).toBeNull();
  });
});

describe("formatHostMemory", () => {
  it("prints gigabytes with one decimal below ten", () => {
    expect(
      formatHostMemory({ totalBytes: 16 * GIB, availableBytes: 1.25 * GIB }),
    ).toBe("1.3 of 16 GB memory available");
    expect(
      formatHostMemory({ totalBytes: 128 * GIB, availableBytes: 96.4 * GIB }),
    ).toBe("96 of 128 GB memory available");
  });
});
