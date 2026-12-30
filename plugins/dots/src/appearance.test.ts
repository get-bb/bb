import { expect, it, vi } from "vitest";
import { encodeAppearance } from "./appearance";
import { engineAsset, resources } from "./engine-assets";

const base = {
  schemaVersion: 3,
  shape: "six_lobed_flower",
  color: "blue",
  eyes: "oval",
  eyewear: "none",
  accessories: ["beret"],
  depth: 0.5,
  hereCharacter: { id: "blue_beret", name: "Felipe" },
};
const encode = (overrides: Record<string, unknown> = {}) =>
  encodeAppearance({
    schema_version: 1,
    appearance: { ...base, ...overrides },
    private: "never forward",
  });

it("encodes the native character and accessory without profile metadata", () => {
  const bytes = Buffer.from(encode()!, "base64");
  expect(bytes.subarray(0, 8).toString()).toBe("ORBAST1\0");
  expect(bytes.readUInt32LE(8)).toBe(base.shape.length);
  expect(bytes.includes("beret")).toBe(true);
  expect(bytes.includes("ORBHERE1")).toBe(true);
  expect(bytes.includes("blue_beret")).toBe(true);
  expect(bytes.includes("never forward")).toBe(false);
  expect(encode({ accessoryColors: { beret: "coral" } })).not.toBe(encode());
});
it("preserves custom parts and skips malformed and unsupported appearances", () => {
  const custom = {
    schemaVersion: 2,
    hereCharacter: undefined,
    model: {
      materials: { body: { albedo: [0.1, 0.2, 0.8] } },
      eyeGazeScale: [0.6, 1],
    },
  };
  expect(Buffer.from(encode(custom)!, "base64").includes("ORBRIG1")).toBe(true);
  for (const changes of [
    { schemaVersion: 8 },
    { color: "a\0b" },
    { shape: "a".repeat(64) },
    { depth: 1e100 },
    { hereCharacter: null },
    { accessories: Array(34).fill("hat") },
    { ...custom, model: { eyes: [] } },
  ])
    expect(encode(changes)).toBeUndefined();
  expect(encodeAppearance(null)).toBeUndefined();
});
it("rejects substituted renderer code, including same-size content, without attaching credentials", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(new Uint8Array(resources.module[1])))
    .mockResolvedValueOnce(
      new Response(new Uint8Array(resources.module[1] + 1)),
    );
  try {
    const signal = new AbortController().signal;
    await expect(engineAsset("module", signal)).rejects.toThrow(
      "Unexpected Orbit resource",
    );
    await expect(engineAsset("module", signal)).rejects.toThrow("size");
    const [url, opts] = request.mock.calls[0];
    expect(String(url)).toMatch(
      /^https:\/\/chatgpt\.com\/_orbit-renderer\/assets\//,
    );
    expect(opts).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(opts?.headers).toBeUndefined();
  } finally {
    request.mockRestore();
  }
});
