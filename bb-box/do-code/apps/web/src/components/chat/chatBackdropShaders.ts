// do-code: the chat column's backdrops (ChatBackdrop), each a fragment shader of our own. All
// are smooth (no grain), drawn in the wash's colours over
// the canvas, and fade out down the column.

const VERTEX = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const HEADER = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform float uPixelRatio;
// How soon the backdrop gives out down the column: 1 on the new thread page, more over a thread.
uniform float uFalloff;
// The wash's three tints, and the brighter (in dark) or deeper (in light) ink for lines.
uniform vec3 uWash[3];
uniform vec3 uLine[3];
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(0.3183099, 0.3678794)) + 0.1;
  p += dot(p, p + 19.19);
  return fract(p.x * p.y);
}

float hash1(float n) {
  return fract(sin(n * 127.1) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * noise(p);
    p = p * 2.03 + 17.3;
    amp *= 0.5;
  }
  return sum;
}

// Where in the column this pixel is: uv (0..1, y down), and s in units of 800 CSS pixels (so a
// pattern is the same size in a narrow column and a wide one).
vec2 columnUv() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  return vec2(uv.x, 1.0 - uv.y);
}

vec2 columnS() {
  vec2 px = gl_FragCoord.xy / uPixelRatio;
  return vec2(px.x, uResolution.y / uPixelRatio - px.y) / 800.0;
}

// How much of the backdrop is here: all of it at the top, none by about 70% of the way down
// (sooner over a thread: uFalloff), reaching a little further on the left.
float cover(vec2 uv) {
  float reach = (uv.y * 1.35 + uv.x * 0.18) * uFalloff;
  float c = 1.0 - smoothstep(0.0, 1.0, reach);
  return c * c;
}

// The three tints, blended by where a slow field puts this pixel.
vec3 tint(vec3 colors[3], float k) {
  k = clamp(k, 0.0, 1.0) * 2.0;
  return k < 1.0 ? mix(colors[0], colors[1], k) : mix(colors[1], colors[2], k - 1.0);
}

// Colour over the canvas, premultiplied. Half a step of noise, too little to see, is added
// before the result is rounded to eight bits: without it a slow dark gradient shows as bands.
void emit(vec3 color, float alpha) {
  alpha = clamp(alpha, 0.0, 1.0);
  float dither = (hash(gl_FragCoord.xy + 0.5) - 0.5) / 255.0;
  outColor = clamp(vec4(color * alpha, alpha) + dither * step(1e-4, alpha), 0.0, 1.0);
}
`;

// The mesh gradient the app had behind its panels (Paper Shaders' MeshGradient, its maths
// ported): colours pulled toward points that drift, bent by a little distortion and swirl. Two
// of its five points are the canvas, drawn here as nothing at all.
const MESH = `
const float DISTORTION = 0.55;
const float SWIRL = 0.3;

vec2 pointAt(float i, float t) {
  float a = i * 0.37;
  float b = 0.6 + fract(i / 3.0) * 0.9;
  float c = 0.8 + fract((i + 1.0) / 4.0);
  return vec2(0.5 + 0.5 * sin(t * b + a), 0.5 + 0.5 * cos(t * c + a * 1.5));
}

void main() {
  vec2 uv = columnUv();
  float c = cover(uv);
  if (c <= 0.0) { outColor = vec4(0.0); return; }
  // Paper's clock at its frame 4000, moving at 0.07 of its speed.
  float t = 22.75 + uTime * 0.035;
  // The shorter side of the column spans 0..1, centred; y grows upward.
  vec2 p = (vec2(uv.x, 1.0 - uv.y) - 0.5) * uResolution / min(uResolution.x, uResolution.y) + 0.5;
  float radius = smoothstep(0.0, 1.0, length(p - 0.5));
  float center = 1.0 - radius;
  for (float i = 1.0; i <= 2.0; i++) {
    p.x += DISTORTION * center / i
      * sin(t + i * 0.4 * smoothstep(0.0, 1.0, p.y))
      * cos(0.2 * t + i * 2.4 * smoothstep(0.0, 1.0, p.y));
    p.y += DISTORTION * center / i * cos(t + i * 2.0 * smoothstep(0.0, 1.0, p.x));
  }
  float angle = -3.0 * SWIRL * radius;
  vec2 q = p - 0.5;
  p = vec2(cos(angle) * q.x - sin(angle) * q.y, sin(angle) * q.x + cos(angle) * q.y) + 0.5;

  vec3 color = vec3(0.0);
  float tinted = 0.0;
  float total = 0.0;
  for (int i = 0; i < 5; i++) {
    float d = length(p - pointAt(float(i), t));
    float weight = 1.0 / (pow(d, 3.5) + 1e-3);
    if (i >= 1 && i <= 3) {
      color += uWash[i - 1] * weight;
      tinted += weight;
    }
    total += weight;
  }
  emit(color / max(tinted, 1e-4), tinted / max(total, 1e-4) * min(1.0, c * 2.2));
}
`;

// Fine strands of light carried along a slow current, each its own width and brightness, with
// light travelling down them.
const THREADS = `
float strands(vec2 s, float density, float seed, float t, out float id) {
  vec2 w = vec2(fbm(s * 0.55 + seed + vec2(t * 0.05, 0.0)), fbm(s * 0.55 + seed + 7.3 - vec2(0.0, t * 0.04)));
  vec2 q = s + 0.9 * (w - 0.5);
  float across = (q.y * 0.9 - q.x * 0.44) * density;
  float along = q.x * 0.9 + q.y * 0.44;
  id = floor(across);
  float r = hash1(id + seed * 13.0);
  float f = abs(fract(across) - 0.5);
  float px = fwidth(across);
  float width = mix(0.012, 0.06, r * r);
  float line = 1.0 - smoothstep(width, width + px * 1.5, f);
  // A strand thinner than a pixel is dimmer, not jagged.
  line *= min(1.0, (width * 2.0) / max(px, 1e-4) + 0.35);
  float halo = exp(-f * f * 60.0) * 0.16;
  float travel = noise(vec2(along * 1.6 - t * (0.12 + r * 0.22) + r * 40.0, id * 0.37));
  float lit = smoothstep(0.3, 0.8, travel);
  return (line + halo) * mix(0.2, 1.0, r) * mix(0.25, 1.0, lit);
}

void main() {
  vec2 uv = columnUv();
  vec2 s = columnS();
  float c = cover(uv);
  if (c <= 0.0) { outColor = vec4(0.0); return; }
  // A third of the pace it was first given, which was restless.
  float t = uTime * 0.35;
  float idA; float idB;
  float a = strands(s, 26.0, 1.0, t, idA);
  float b = strands(s * 1.07 + 3.1, 58.0, 2.0, t * 0.8, idB) * 0.55;
  vec3 wash = tint(uWash, fbm(s * 0.9 + t * 0.03));
  vec3 lineA = tint(uLine, hash1(idA * 1.7));
  vec3 lineB = tint(uLine, hash1(idB * 2.3 + 5.0));
  float washA = 0.4 * c;
  float ink = clamp(a + b, 0.0, 1.0) * c;
  vec3 line = (lineA * a + lineB * b) / max(a + b, 1e-4);
  vec3 color = mix(wash, line, ink / max(ink + washA * (1.0 - ink), 1e-4));
  emit(color, washA + ink * (1.0 - washA));
}
`;

// Curtains of light hanging from the top, each with a wavering hem and fine vertical rays.
const AURORA = `
void main() {
  vec2 uv = columnUv();
  vec2 s = columnS();
  float c = cover(uv);
  float t = uTime;
  vec3 color = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float x = s.x + fi * 3.7;
    float hem = 0.16 + 0.11 * fi
      + 0.10 * sin(x * 2.1 + t * (0.22 + 0.05 * fi) + fi * 2.0)
      + 0.16 * (fbm(vec2(x * 1.4 + t * 0.06, fi * 5.0 + t * 0.04)) - 0.5);
    float d = hem - s.y;
    // Soft and long above the hem, short below it.
    float glow = d > 0.0 ? exp(-d * 5.0) : exp(d * 9.0);
    float sway = 0.25 * sin(s.y * 5.0 + t * 0.3 + fi);
    float rays = 0.35 + 0.65 * (0.6 * noise(vec2(x * 3.0 + sway, t * 0.1 + fi * 9.0)) + 0.4 * noise(vec2(x * 11.0 + sway * 2.0, t * 0.16 + fi * 4.0)));
    float strength = glow * rays * (0.75 - 0.12 * fi);
    color += uLine[i] * strength;
    total += strength;
  }
  vec3 wash = tint(uWash, uv.x + 0.2 * sin(t * 0.1));
  float washA = 0.3 * c;
  float ink = clamp(total * 0.6, 0.0, 1.0) * min(1.0, c * 2.4);
  vec3 line = color / max(total, 1e-4);
  emit(mix(wash, line, ink / max(ink + washA * (1.0 - ink), 1e-4)), washA + ink * (1.0 - washA));
}
`;

// Wisps of light that curl and re-form, as smoke does (the sum of two water caustics).
const SMOKE = `
float caustic(vec2 p, float t) {
  const float TAU = 6.28318530718;
  p = mod(p * TAU, TAU) - 250.0;
  vec2 i = p;
  float c = 1.0;
  float inten = 0.005;
  for (int n = 0; n < 5; n++) {
    float tt = t * (1.0 - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 5.0;
  c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.0);
}

void main() {
  vec2 uv = columnUv();
  vec2 s = columnS();
  float c = cover(uv);
  if (c <= 0.0) { outColor = vec4(0.0); return; }
  float t = uTime * 0.35;
  float k = caustic(s * 1.9 + vec2(t * 0.02, 0.0), t);
  k += 0.4 * caustic(s * 1.1 + 0.37, t * 0.7 + 4.0);
  float field = fbm(s * 0.8 + vec2(t * 0.05, -t * 0.03));
  vec3 wash = tint(uWash, field);
  vec3 line = tint(uLine, 1.0 - field);
  float washA = 0.5 * c;
  float ink = clamp(k * 0.42, 0.0, 1.0) * c;
  emit(mix(wash, line, ink / max(ink + washA * (1.0 - ink), 1e-4)), washA + ink * (1.0 - washA));
}
`;

// A drifting height map drawn as contour lines, every fifth one heavier, over a faint wash.
const CONTOURS = `
float height(vec2 s, float t) {
  vec2 q = s * 1.15;
  vec2 w = vec2(fbm(q + vec2(t * 0.045, 0.0)), fbm(q + 5.2 - vec2(0.0, t * 0.04)));
  return fbm(q + 1.6 * w + vec2(-t * 0.02, t * 0.015));
}

void main() {
  vec2 uv = columnUv();
  vec2 s = columnS();
  float c = cover(uv);
  if (c <= 0.0) { outColor = vec4(0.0); return; }
  float t = uTime;
  float h = height(s, t);
  float levels = h * 34.0;
  float px = fwidth(levels);
  float f = abs(fract(levels) - 0.5);
  float fine = 1.0 - smoothstep(0.0, px * 1.3, f);
  float major = abs(fract(levels / 5.0) - 0.5) * 5.0;
  float bold = 1.0 - smoothstep(px * 0.5, px * 1.7, major);
  // Where the slope is so steep that the lines would run together, they give way.
  float room = 1.0 - smoothstep(0.25, 0.6, px);
  float lines = (fine * 0.3 + bold * 0.42) * room;
  vec3 wash = tint(uWash, h * 1.7 - 0.35);
  vec3 line = tint(uLine, h * 1.7 - 0.35);
  float washA = (0.3 + 0.35 * smoothstep(0.35, 0.75, h)) * c;
  float ink = clamp(lines, 0.0, 1.0) * min(1.0, c * 1.8);
  emit(mix(wash, line, ink / max(ink + washA * (1.0 - ink), 1e-4)), washA + ink * (1.0 - washA));
}
`;

export const CHAT_BACKDROP_SHADERS = {
  mesh: MESH,
  threads: THREADS,
  aurora: AURORA,
  smoke: SMOKE,
  contours: CONTOURS,
} as const;

export type ChatBackdropShader = keyof typeof CHAT_BACKDROP_SHADERS;

export type Rgb = readonly [number, number, number];

export interface ChatBackdropPainter {
  /** Draws the backdrop at `time` seconds for a canvas of this size in CSS pixels. */
  draw(input: {
    readonly width: number;
    readonly height: number;
    readonly time: number;
    /** How soon it gives out down the column: 1 is about 70% of the way. */
    readonly falloff: number;
    readonly wash: readonly Rgb[];
    readonly line: readonly Rgb[];
  }): void;
  dispose(): void;
}

// About 2 MP.
const MAX_PIXEL_COUNT = 1920 * 1080;

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn("chat backdrop shader:", gl.getShaderInfoLog(shader));
  gl.deleteShader(shader);
  return null;
}

/** A painter of `shader` for `canvas`, or null where WebGL 2 will not have it. */
export function createChatBackdropPainter(
  canvas: HTMLCanvasElement,
  shader: ChatBackdropShader,
): ChatBackdropPainter | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(
    gl,
    gl.FRAGMENT_SHADER,
    HEADER + CHAT_BACKDROP_SHADERS[shader],
  );
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  // One triangle over the whole canvas.
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, "aPosition");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const uResolution = uniform("uResolution");
  const uTime = uniform("uTime");
  const uPixelRatio = uniform("uPixelRatio");
  const uFalloff = uniform("uFalloff");
  const uWash = uniform("uWash");
  const uLine = uniform("uLine");
  return {
    draw({ width, height, time, falloff, wash, line }) {
      if (gl.isContextLost() || width <= 0 || height <= 0) return;
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(MAX_PIXEL_COUNT / (width * height)),
      );
      const w = Math.max(1, Math.round(width * ratio));
      const h = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uResolution, w, h);
      gl.uniform1f(uTime, time);
      gl.uniform1f(uPixelRatio, ratio);
      gl.uniform1f(uFalloff, falloff);
      gl.uniform3fv(uWash, new Float32Array(wash.slice(0, 3).flat()));
      gl.uniform3fv(uLine, new Float32Array(line.slice(0, 3).flat()));
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
