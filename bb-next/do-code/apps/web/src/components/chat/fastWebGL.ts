/** Whether a WebGL renderer string names a software rasterizer. */
export function isSoftwareRenderer(renderer: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render driver|microsoft basic/i.test(
    renderer,
  );
}

let gpuVerdict: boolean | undefined;

/**
 * Whether this browser draws WebGL on a real GPU. A context asked for with
 * `failIfMajorPerformanceCaveat` is refused where it would be drawn in software; where it is
 * given anyway, the renderer's name tells. Asked once per page.
 */
export function hasFastWebGL(): boolean {
  if (gpuVerdict !== undefined) return gpuVerdict;
  gpuVerdict = false;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const gl = canvas.getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });
    if (!gl) return gpuVerdict;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info
      ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? "")
      : String(gl.getParameter(gl.RENDERER) ?? "");
    gpuVerdict = !isSoftwareRenderer(renderer);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    gpuVerdict = false;
  }
  return gpuVerdict;
}
