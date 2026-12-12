import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildPluginApp } from "./build-plugin-app.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

it("honors source exclusions relative to the imported stylesheet", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-plugin-source-"));
  try {
    await mkdir(join(root, "styles"));
    await mkdir(join(root, "examples"));
    await Promise.all([
      writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "bb-plugin-source-fixture",
          version: "1.0.0",
          bb: {
            name: "Source fixture",
            description: "Exercises stylesheet-relative Tailwind scanning.",
            branding: { icon: "Paintbrush" },
            server: "./server.ts",
            app: "./entry.ts",
          },
        }),
      ),
      writeFile(join(root, "server.ts"), "export default function init() {}"),
      writeFile(
        join(root, "entry.ts"),
        'import "./styles/palette.css";\nexport default "flex-col";\n// select-all\n',
      ),
      writeFile(join(root, "examples", "handbook.md"), "tracking-widest\n"),
      writeFile(join(root, "fixture.test.ts"), "cursor-help\n"),
    ]);

    const sheet = join(root, "styles", "palette.css");
    const authoredCss = ".source-fixture-accent { color: rebeccapurple; }\n";
    const toolchain = await resolvePluginBuildToolchain(
      join(root, ".toolchain"),
    );
    const buildCss = async () =>
      readFile(
        (await buildPluginApp(root, "1.0.0", toolchain)).cssPath,
        "utf8",
      );

    await writeFile(sheet, authoredCss);
    expect(await buildCss()).toContain(".tracking-widest{");

    await writeFile(
      sheet,
      '@source not "../examples/handbook.md";\n' + authoredCss,
    );
    const css = await buildCss();
    expect(css).toContain(".flex-col{");
    expect(css).toContain(".select-all{");
    expect(css).toContain(".cursor-help{");
    expect(css).toContain(".source-fixture-accent{");
    expect(css).not.toMatch(/\.tracking-widest\{|@source\b/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("applies globs in a stylesheet reached through a CSS module without changing its exports", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-plugin-source-"));
  try {
    await mkdir(join(root, "styles"));
    await mkdir(join(root, "docs"));
    await Promise.all([
      writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "bb-plugin-source-module-fixture",
          version: "1.0.0",
          bb: {
            name: "Source module fixture",
            description: "Verifies CSS module source exclusions.",
            branding: { icon: "Paintbrush" },
            server: "./server.ts",
            app: "./entry.ts",
          },
        }),
      ),
      writeFile(join(root, "server.ts"), "export default function init() {}"),
      writeFile(
        join(root, "entry.ts"),
        'import styles from "./button.module.css";\nexport default [styles.control, "items-center"];',
      ),
      writeFile(
        join(root, "button.module.css"),
        '@import "./styles/filters.css";\n' +
          '@source not "./docs/example.md";\n' +
          ".control { color: rebeccapurple; }",
      ),
      writeFile(
        join(root, "styles", "filters.css"),
        ".badge { /* { */ background: blue; }\n" +
          "/* @source not '../entry.ts'; */\n" +
          "@source not '../docs/guide-*.md';\n",
      ),
      writeFile(join(root, "docs", "guide-styles.md"), "justify-end\n"),
      writeFile(join(root, "docs", "example.md"), "justify-start\n"),
    ]);

    const toolchain = await resolvePluginBuildToolchain(
      join(root, ".toolchain"),
    );
    const { jsPath, cssPath } = await buildPluginApp(root, "1.0.0", toolchain, {
      minify: false,
      hostProvidedZod: false,
    });
    const [js, css] = await Promise.all([
      readFile(jsPath, "utf8"),
      readFile(cssPath, "utf8"),
    ]);
    expect(js).toContain('"button_control"');
    expect(css).toContain(".button_control");
    expect(css).toContain(".badge");
    expect(css).toContain(".items-center");
    expect(css).not.toMatch(/\.justify-(?:start|end)\b|@source\b/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
