import { z } from "zod";

const label = z
  .string()
  .refine((s) => !s.includes("\0") && Buffer.byteLength(s) <= 63);
const xyz = z.tuple([z.number(), z.number(), z.number()]);
const xy = z.tuple([z.number(), z.number()]);
const part = z.object({
  offset: xyz.optional(),
  rotation: xyz.optional(),
  scale: xyz.optional(),
});
const palette = <T extends z.ZodType>(schema: T) =>
  z.record(label, schema).refine((x) => Object.keys(x).length <= 32);
const model = z.object({
  body: z
    .object({
      variant: label.optional(),
      scale: xyz.optional(),
      upperStart: z.number().optional(),
      upperScale: z.number().optional(),
      volume: z
        .object({
          halfDepth: z.number().optional(),
          shoulderFullness: z.number().optional(),
          lobes: z
            .array(z.object({ center: xy, radius: xy, strength: z.number() }))
            .max(16)
            .optional(),
        })
        .optional(),
    })
    .optional(),
  eyes: z
    .array(
      z.object({
        position: xyz,
        rotation: xyz.optional(),
        scale: xyz.optional(),
        reflectX: z.boolean().optional(),
        surfaceRelative: z.boolean().optional(),
      }),
    )
    .length(2)
    .optional(),
  eyeMount: z.enum(["authored", "body", "body-fixed"]).optional(),
  closedLidScale: xyz.optional(),
  pupilScale: xyz.optional(),
  eyewear: part.optional(),
  eyewearBridge: z.boolean().optional(),
  eyewearVariant: z.literal("round_sunglasses_no_sidecaps").optional(),
  accessories: palette(part).optional(),
  materials: palette(
    z.object({
      albedo: xyz.optional(),
      roughness: z.number().optional(),
      reflectance: z.number().optional(),
      surface: label.optional(),
      glowIntensity: z.number().optional(),
    }),
  ).optional(),
  headphones: z
    .object({
      top: z.number().optional(),
      cushionScale: xyz.optional(),
      bandThicknessScale: z.number().optional(),
    })
    .optional(),
  restingEyeClosure: z.number().optional(),
  eyewearSurfaceAlignment: z.number().optional(),
  eyeGazeScale: xy.optional(),
});
const character = z.object({ id: label, name: label });
const manifest = z.object({
  schema_version: z.literal(1),
  appearance: z.object({
    schemaVersion: z.number().int().min(1).max(5),
    shape: label,
    color: label,
    eyes: label,
    eyewear: label,
    accessories: z.array(label).max(32),
    accessoryColors: palette(label).optional(),
    depth: z.number(),
    studioShape: label.optional(),
    studioGallerySlot: label.optional(),
    model: model.optional(),
    hereCharacter: character.optional(),
    sourceCharacter: character.optional(),
  }),
});

class State {
  readonly bytes = Buffer.alloc(65536);
  length = 0;
  tag(s: string) {
    this.length += this.bytes.write(s, this.length, "utf8");
  }
  byte(n: number) {
    this.length = this.bytes.writeUInt8(n, this.length);
  }
  flag(on: boolean) {
    this.byte(on ? 1 : 0);
  }
  count(n: number) {
    this.length = this.bytes.writeUInt32LE(n, this.length);
  }
  text(s: string) {
    this.count(Buffer.byteLength(s));
    this.tag(s);
  }
  scalar(n: number) {
    if (!Number.isFinite(Math.fround(n))) throw new RangeError();
    this.length = this.bytes.writeFloatLE(n || 0, this.length);
  }
  vector(v: number[] = [1, 1, 1]) {
    for (const n of v) this.scalar(n);
  }
  part(p: z.infer<typeof part>) {
    this.vector(p.offset ?? [0, 0, 0]);
    this.vector(p.rotation ?? [0, 0, 0]);
    this.vector(p.scale);
  }
  map<T>(values: Record<string, T>, write: (value: T) => void) {
    const keys = Object.keys(values).sort();
    this.count(keys.length);
    for (const k of keys) {
      this.text(k);
      write(values[k]);
    }
  }
  model(m: z.infer<typeof model>) {
    this.text(m.body?.variant ?? "");
    this.vector(m.body?.scale);
    this.scalar(m.body?.upperStart ?? 0.35);
    this.scalar(m.body?.upperScale ?? 1);
    const volume = m.body?.volume;
    this.flag(!!volume);
    if (volume) {
      this.scalar(volume.halfDepth ?? 0.4);
      this.scalar(volume.shoulderFullness ?? 1);
      this.count(volume.lobes?.length ?? 0);
      for (const l of volume.lobes ?? []) {
        this.vector(l.center);
        this.vector(l.radius);
        this.scalar(l.strength);
      }
    }
    this.flag(!!m.eyes);
    for (const eye of m.eyes ?? []) {
      this.vector(eye.position);
      this.vector(eye.rotation ?? [0, 0, 0]);
      this.vector(eye.scale);
      this.flag(!!eye.reflectX);
      this.flag(!!eye.surfaceRelative);
    }
    this.byte(m.eyeMount === "body-fixed" ? 2 : m.eyeMount === "body" ? 1 : 0);
    this.text("");
    this.vector(m.closedLidScale);
    this.vector(m.pupilScale);
    this.flag(!!m.eyewear);
    if (m.eyewear) this.part(m.eyewear);
    this.flag(!!m.eyewearBridge);
    this.map(m.accessories ?? {}, (p) => this.part(p));
    this.map(m.materials ?? {}, (material) => {
      const { albedo, roughness, reflectance, surface, glowIntensity } =
        material;
      this.byte(
        [albedo, roughness, reflectance, surface, glowIntensity].reduce<number>(
          (bits, v, i) => (v === undefined ? bits : bits | (1 << i)),
          0,
        ),
      );
      if (albedo) this.vector(albedo);
      if (roughness !== undefined) this.scalar(roughness);
      if (reflectance !== undefined) this.scalar(reflectance);
      if (surface !== undefined) this.text(surface);
      if (glowIntensity !== undefined) this.scalar(glowIntensity);
    });
    const top = m.headphones?.top;
    this.flag(top !== undefined);
    if (top !== undefined) this.scalar(top);
    this.vector(m.headphones?.cushionScale);
    if (m.eyewearVariant) {
      this.tag("ORBEYE1\0");
      this.text(m.eyewearVariant);
    }
    const lid = m.restingEyeClosure ?? 0,
      band = m.headphones?.bandThicknessScale ?? 1,
      alignment = m.eyewearSurfaceAlignment ?? 1,
      gaze = m.eyeGazeScale ?? [1, 1];
    if (
      lid !== 0 ||
      band !== 1 ||
      alignment !== 1 ||
      gaze.some((v) => v !== 1)
    ) {
      this.tag("ORBRIG1\0");
      this.scalar(lid);
      this.scalar(band);
      this.scalar(alignment);
      this.vector(gaze);
    }
  }
}

export function encodeAppearance(value: unknown): string | undefined {
  const a = manifest.safeParse(value).data?.appearance;
  if (!a || (a.studioShape === "donut" && !a.studioGallerySlot)) return;
  const version = a.schemaVersion;
  if (
    (version === 3) !== !!a.hereCharacter ||
    (version === 4 || version === 5) !== !!a.sourceCharacter ||
    (a.model && version !== 2 && version !== 5)
  )
    return;
  try {
    const w = new State();
    w.tag("ORBAST1\0");
    for (const name of [a.shape, a.color, a.eyes, a.eyewear]) w.text(name);
    w.count(a.accessories.length);
    for (const entry of a.accessories) w.text(entry);
    const colors = { ...a.accessoryColors };
    for (const name of [
      "feather",
      "halo",
      "piercings",
      "moustache",
      "teardrop",
    ])
      if (!a.accessories.includes(name)) delete colors[name];
    w.map(colors, (v) => w.text(v));
    w.flag(false);
    w.scalar(a.depth);
    w.flag(!!a.model);
    if (a.model) w.model(a.model);
    const source = a.hereCharacter ?? a.sourceCharacter;
    if (source) {
      w.tag(
        version === 3 ? "ORBHERE1" : version === 4 ? "ORBSRC01" : "ORBFLAG1",
      );
      w.text(source.id);
      w.text(source.name);
    }
    return w.bytes.toString("base64", 0, w.length);
  } catch {
    return;
  }
}
