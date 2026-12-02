// do-code: draws the pictures an installed app is given, from public/mark.svg (Do Code's
// placeholder "DC" mark): the manifest's icons, one of them maskable (the glyph inside the
// middle four fifths, the square filled to its edges), and the small white glyph Android
// puts in the status bar beside a notification. Run by hand when the mark changes, with a
// Chromium to draw them (Playwright is the server package's):
//   PLAYWRIGHT_CHROMIUM_PATH=…/chrome node apps/web/scripts/icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../server/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const at = (name) => new URL(`../public/${name}`, import.meta.url);
const mark = readFileSync(at("mark.svg"), "utf8");
const glyph = /<g [\s\S]*<\/g>/.exec(mark)[0];
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath });
const page = await browser.newPage();

async function draw(file, size, svg) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}`,
  );
  writeFileSync(at(file), await page.screenshot({ omitBackground: true }));
}

const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">`;
const within = (scale, inner) =>
  `<g transform="translate(12 12) scale(${scale}) translate(-12 -12)">${inner}</g>`;
const maskable = `${open}<rect width="24" height="24" fill="#161616"/>${within(0.72, glyph)}</svg>`;
const badge = `${open}${within(1.3, glyph.replace(/stroke="#[0-9a-f]+"/i, 'stroke="#ffffff"'))}</svg>`;

await draw("icon-192.png", 192, mark);
await draw("icon-512.png", 512, mark);
await draw("icon-maskable-512.png", 512, maskable);
await draw("badge-96.png", 96, badge);
await browser.close();
