import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const origin = "https://getbb.app";
const iconPath =
  /^\/marketplace\/v1\/(?:icons\/[a-z0-9_-]+-([a-f0-9]{8})|assets\/([a-f0-9]{32}))\.(?:svg|png|webp)$/u;

export async function stageMarketplaceIcons(directory, fetchImpl = fetch) {
  const deadline = AbortSignal.timeout(90_000);
  const get = async (url) => {
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
    });
    if (response.status !== 200) throw new Error("HTTP " + response.status);
    return response;
  };

  const icons = new Map();
  for (const version of ["v1", "v2"]) {
    const manifest = origin + "/marketplace/" + version + "/marketplace.json";
    try {
      const { plugins } = await (await get(manifest)).json();
      for (const plugin of plugins) {
        const value = plugin?.icon?.url;
        if (typeof value !== "string" || !URL.canParse(value, manifest))
          continue;
        const url = new URL(value, manifest);
        if (url.origin !== origin || url.search || url.hash) continue;
        const match = iconPath.exec(url.pathname);
        if (match) icons.set(url.pathname, match[1] ?? match[2]);
      }
    } catch (error) {
      console.warn(
        "Could not snapshot " + version + " marketplace icons:",
        error.message,
      );
    }
  }

  const pending = icons.entries();
  let staged = 0;
  async function worker() {
    for (const [path, hash] of pending) {
      if (deadline.aborted) return;
      let bytes;
      try {
        bytes = Buffer.from(await (await get(origin + path)).arrayBuffer());
      } catch {
        continue;
      }
      if (
        bytes.length > 256 * 1024 ||
        !createHash("sha256").update(bytes).digest("hex").startsWith(hash)
      )
        continue;
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      staged++;
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  return { staged, candidates: icons.size };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = fileURLToPath(new URL("../dist/client/", import.meta.url));
  const { staged, candidates } = await stageMarketplaceIcons(directory);
  console.log(
    "Staged " +
      staged +
      "/" +
      candidates +
      " marketplace icons; misses use R2.",
  );
}
