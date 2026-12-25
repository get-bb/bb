import type { StorageApi } from "@get-bb/plugin";
import { z } from "zod";
import type { ImageDefinition } from "./image-definition.js";
import {
  modalImageSchema,
  modalLaunchOptionsSchema,
  sandboxPresetSchema,
  type ModalLaunchOptions,
} from "./contract.js";
import { readStandardImage } from "./standard-image.js";

const PRESETS_KEY = "sandbox-size-presets";
const EXTRA_IMAGES_KEY = "named-images";

function requireUniqueNames(
  kind: string,
  entries: readonly { name: string }[],
): void {
  const names = new Set<string>();
  for (const entry of entries) {
    const normalized = entry.name.toLocaleLowerCase();
    if (names.has(normalized)) {
      throw new Error(`${kind} names must be unique.`);
    }
    names.add(normalized);
  }
}

export function modalLaunchOptions(
  ctx: { storage: Pick<StorageApi, "kv"> },
  image: ImageDefinition,
) {
  async function get(): Promise<ModalLaunchOptions> {
    const [storedPresets, storedImages, standard] = await Promise.all([
      ctx.storage.kv.get<unknown>(PRESETS_KEY),
      ctx.storage.kv.get<unknown>(EXTRA_IMAGES_KEY),
      image.get(),
    ]);
    const presets =
      storedPresets === undefined
        ? []
        : z.array(sandboxPresetSchema).max(20).parse(storedPresets);
    const extraImages =
      storedImages === undefined
        ? []
        : z.array(modalImageSchema).max(19).parse(storedImages);
    const options = {
      presets,
      images: [
        {
          name: "Default",
          source: "dockerfile" as const,
          dockerfile: standard.dockerfile,
        },
        ...extraImages,
      ],
    };
    requireUniqueNames("Preset", options.presets);
    requireUniqueNames("Image", options.images);
    return options;
  }

  async function set(value: ModalLaunchOptions): Promise<ModalLaunchOptions> {
    const parsed = modalLaunchOptionsSchema.parse(value);
    const [standard, ...extraImages] = parsed.images;
    if (standard?.name !== "Default" || standard.source !== "dockerfile") {
      throw new Error(
        'The first image must be the bundled "Default" Dockerfile.',
      );
    }
    requireUniqueNames("Preset", parsed.presets);
    requireUniqueNames("Image", parsed.images);
    await Promise.all(
      parsed.images.map((entry) =>
        entry.source === "dockerfile"
          ? readStandardImage(entry.dockerfile)
          : Promise.resolve(),
      ),
    );
    await image.set(standard.dockerfile);
    await Promise.all([
      ctx.storage.kv.set(PRESETS_KEY, parsed.presets),
      ctx.storage.kv.set(EXTRA_IMAGES_KEY, extraImages),
    ]);
    return get();
  }

  return { get, set };
}

export type ModalLaunchOptionsStore = ReturnType<typeof modalLaunchOptions>;
