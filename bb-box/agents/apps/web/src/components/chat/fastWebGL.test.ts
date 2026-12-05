import { describe, expect, it } from "vite-plus/test";

import { isSoftwareRenderer } from "./fastWebGL";

describe("isSoftwareRenderer", () => {
  it("names software rasterizers", () => {
    expect(
      isSoftwareRenderer(
        "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
      ),
    ).toBe(true);
    expect(isSoftwareRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe(true);
    expect(
      isSoftwareRenderer(
        "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)",
      ),
    ).toBe(true);
  });

  it("passes GPUs", () => {
    expect(
      isSoftwareRenderer(
        "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
      ),
    ).toBe(false);
    expect(isSoftwareRenderer("NVIDIA GeForce RTX 4070/PCIe/SSE2")).toBe(false);
  });
});
