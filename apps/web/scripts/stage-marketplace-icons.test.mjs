import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stageMarketplaceIcons } from "./stage-marketplace-icons.mjs";

const root = "https://getbb.app/marketplace/";
const svg = "<svg/>";
const hash = createHash("sha256").update(svg).digest("hex");
const icon = "icons/clock-" + hash.slice(0, 8) + ".svg";
const asset = "assets/" + hash.slice(0, 32) + ".svg";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "marketplace-icons-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function catalog(...urls) {
  return Response.json({ plugins: urls.map((url) => ({ icon: { url } })) });
}

await test("snapshots each hashed icon once at its existing v1 path", async (t) => {
  const directory = await fixture(t);
  const requested = [];
  const result = await stageMarketplaceIcons(directory, async (url, init) => {
    assert.equal(init.redirect, "error");
    requested.push(url);
    if (url === root + "v1/marketplace.json")
      return catalog("./" + icon, "./icons/plain.svg");
    if (url === root + "v2/marketplace.json")
      return catalog(
        root + "v1/" + icon,
        root + "v1/" + asset,
        "https://example.org/marketplace/v1/" + icon,
        root + "v1/" + icon + "?version=1",
        root + "v1/assets/_headers",
        root + "v1/" + icon + ".html",
      );
    return new Response(svg);
  });
  assert.deepEqual(result, { staged: 2, candidates: 2 });
  assert.deepEqual(
    requested.sort(),
    ["v1/marketplace.json", "v2/marketplace.json", "v1/" + icon, "v1/" + asset]
      .map((path) => root + path)
      .sort(),
  );
  for (const path of [icon, asset]) {
    assert.equal(
      await readFile(join(directory, "marketplace/v1", path), "utf8"),
      svg,
    );
  }
});

await test("leaves unavailable and hash-mismatched paths to the R2 handler", async (t) => {
  const directory = await fixture(t);
  const result = await stageMarketplaceIcons(directory, async (url) => {
    if (url === root + "v1/marketplace.json") throw new Error("offline");
    if (url === root + "v2/marketplace.json")
      return catalog(root + "v1/" + icon, root + "v1/" + asset);
    if (url.endsWith(asset)) return new Response(svg, { status: 404 });
    return new Response("changed");
  });
  assert.deepEqual(result, { staged: 0, candidates: 2 });
  assert.deepEqual(await readdir(directory), []);
});
