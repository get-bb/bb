import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };

const read = (file: string) =>
  readFile(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");

it.each(Object.entries(manifest.exports))(
  "%s needs only its peers",
  async (_name, entry) => {
    const peers = Object.keys(manifest.peerDependencies);
    for (const file of [entry.default, entry.types])
      for (const [, specifier] of (await read(file)).matchAll(
        /(?:\bfrom |\bimport\(|^import )["']([^"']+)["']/gmu,
      ))
        expect(peers).toContain(
          specifier === "react"
            ? "@types/react"
            : specifier?.replace(/^(@get-bb\/plugin)\/.+/u, "$1"),
        );
  },
);

it.each(Object.entries(manifest.exports))(
  "%s has the services that its source lists, and no others",
  async (_name, entry) => {
    const services = async (file: string) =>
      Object.values(
        (await import(new URL(`../${file}`, import.meta.url).href)) as Record<
          string,
          { id?: string; members?: object }
        >,
      ).flatMap(({ id, members }) =>
        id === undefined ? [] : [[id, Object.keys(members!)] as const],
      );
    const published = await services(entry.default);
    expect(new Map(published)).toEqual(new Map(await services(entry.source)));
    const mentioned = new Set(
      [
        ...(await read(entry.default)).matchAll(
          /defineService\d*\(\s*"([^"]+)"/gu,
        ),
      ].map(([, id]) => id),
    );
    expect([...mentioned].sort()).toEqual(published.map(([id]) => id).sort());
  },
);
