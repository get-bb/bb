#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SOURCE_EXCLUDE =
  /(^|\/)(node_modules|dist|build|generated|bundled-types|__fixtures__|__snapshots__)\//u;
const TEST_FILE =
  /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|test|tests)\//u;
const STORY_FILE = /\.stories\.[cm]?[jt]sx?$/u;
const UI_ROOTS = ["apps/app/src/", "packages/shared-ui/src/", "plugins/"];

function underAny(roots) {
  return (rel) => roots.some((root) => rel.startsWith(root));
}

const SETTINGS_SCREEN_ENTRY_FILES = new Set([
  "apps/app/src/components/layout/AppLayout.tsx",
  "apps/app/src/components/layout/routeSidebar.tsx",
  "apps/app/src/components/plugin/PluginSettings.tsx",
  "apps/app/src/settings-sections/parts.ts",
  "apps/app/src/views/MachineSettingsView.tsx",
  "apps/app/src/views/ProjectDetailSettingsView.tsx",
  "apps/app/src/views/SettingsView.tsx",
]);

export const RULES = [
  {
    id: "no-arbitrary-text-size",
    files: (rel) =>
      underAny(UI_ROOTS)(rel) &&
      /\.(tsx|ts|css)$/u.test(rel) &&
      !TEST_FILE.test(rel) &&
      !STORY_FILE.test(rel),
    pattern: /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/gu,
    message:
      "Arbitrary text size. Use a typography token (text-2xs, text-xs, text-sm, text-base, ...; defined as --text-* in apps/app/src/components/ui/theme.css) so compact and desktop scales stay consistent.",
  },
  {
    id: "no-achromatic-oklch",
    files: (rel) =>
      underAny(UI_ROOTS)(rel) &&
      /\.(tsx|ts|css)$/u.test(rel) &&
      !TEST_FILE.test(rel),
    pattern:
      /oklch\(\s*[\d.]+%?\s+0(?:\.0+)?\s+(?:0(?:\.0+)?|none)\s*(?:\/[^)]*)?\)/gu,
    message:
      "Achromatic oklch literal. Derive greys from --canvas/--ink (color-mix in oklch for opaque steps, oklab for translucent ones) so themes with a tinted canvas stay coherent. See theme.css and theme.test.ts.",
  },
  {
    id: "no-css-scope",
    files: (rel) =>
      /^(apps|packages|plugins)\//u.test(rel) &&
      /\.(css|tsx|ts|mjs)$/u.test(rel) &&
      !TEST_FILE.test(rel),
    pattern: /@scope\s*[({]/gu,
    message:
      "CSS @scope causes severe WebKit style-recalculation costs. Confine styles with zero-specificity :where(<roots>) selector arms, as packages/plugin-build/src/scope-plugin-utilities.ts does.",
  },
  {
    id: "no-mocked-database",
    files: (rel) => /\.[cm]?[jt]sx?$/u.test(rel) && TEST_FILE.test(rel),
    pattern:
      /vi\.(?:do)?[mM]ock\(\s*["'](?:@bb\/db(?:\/[^"']*)?|better-sqlite3|node:sqlite|drizzle-orm(?:\/[^"']*)?)["']/gu,
    message:
      "Do not mock the database. Use createMigratedConnection() from @bb/db/testing: a real SQLite database copied from a template built once by the real migrations.",
  },
  {
    id: "no-direct-modal-primitive",
    files: (rel) =>
      /^(apps\/app\/src|plugins)\//u.test(rel) &&
      /\.(tsx|ts)$/u.test(rel) &&
      rel !== "apps/app/src/lib/plugin-frontend.ts" &&
      !TEST_FILE.test(rel) &&
      !STORY_FILE.test(rel),
    pattern:
      /from\s+["'](?:@radix-ui\/react-dialog|@radix-ui\/react-alert-dialog|vaul)["']/gu,
    message:
      "Import dialogs and drawers from @bb/shared-ui. Raw Radix/vaul modals add inert/aria-hidden to the app root; compact slide-outs, pickers and popovers use the shared persistent responsive drawer (@bb/shared-ui/responsive-drawer).",
  },
  {
    id: "settings-screen-stays-separate",
    files: (rel) =>
      rel.startsWith("apps/app/src/") &&
      /\.tsx?$/u.test(rel) &&
      !TEST_FILE.test(rel) &&
      !STORY_FILE.test(rel) &&
      !rel.startsWith("apps/app/src/components/settings/") &&
      !SETTINGS_SCREEN_ENTRY_FILES.has(rel),
    pattern:
      /["'](?:@\/components|(?:\.\.?\/)+(?:components\/)?)\/?settings\//gu,
    message:
      "Other parts of the app must not import the settings screen, so it can move into a plugin. Link to it with @/lib/settings-sections, and keep code that others need next to its other users.",
  },
  {
    id: "settings-frame-is-plugin-ready",
    files: (rel) =>
      rel.startsWith("apps/app/src/settings-frame/") &&
      /\.tsx?$/u.test(rel) &&
      !TEST_FILE.test(rel),
    pattern:
      /\bfrom\s+["'](?!react["']|\.\/|@bb\/shared-ui\/|@bb\/domain\/|@get-bb\/plugin(?:-sdk)?(?:\/(?!internal\/)|["']))[^"']+["']/gu,
    message:
      "The settings frame moves into a plugin, so it uses only React, @bb/shared-ui, @bb/domain helpers and the public plugin API. Pass anything else in as a prop from components/settings/SettingsSidebar.tsx.",
  },
  {
    id: "vitest-shared-worker-projects",
    files: (rel) =>
      /^(apps|packages|tests)\/.*\/vitest\.config\.[cm]?[jt]s$/u.test(rel) &&
      !/\/(__fixtures__|fixtures)\//u.test(rel),
    test: (text) =>
      /\b(sharedWorkerProjects|defineWorkspaceTestConfig)\b/u.test(text)
        ? 0
        : 1,
    message:
      "Vitest configs build their projects with sharedWorkerProjects (or defineWorkspaceTestConfig) from vitest.shared.ts: Node tests share workers (isolate: false), DOM tests and files that mutate worker-global state get isolated workers.",
  },
];

export function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((rel) => rel !== "" && !SOURCE_EXCLUDE.test(rel));
}

export function scan(root, rules = RULES) {
  const files = trackedFiles(root);
  const counts = {};
  const hits = [];
  for (const rule of rules) {
    counts[rule.id] = {};
    for (const rel of files) {
      if (!rule.files(rel)) continue;
      let text;
      try {
        text = readFileSync(join(root, rel), "utf8");
      } catch {
        continue;
      }
      let count = 0;
      if (rule.test) {
        count = rule.test(text);
        if (count > 0) hits.push({ rule: rule.id, rel, line: 1, match: "" });
      } else {
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          for (const match of lines[i].matchAll(rule.pattern)) {
            count++;
            hits.push({ rule: rule.id, rel, line: i + 1, match: match[0] });
          }
        }
      }
      if (count > 0) counts[rule.id][rel] = count;
    }
  }
  return { counts, hits };
}

export function compare(counts, baseline, rules = RULES) {
  const problems = [];
  for (const rule of rules) {
    const live = counts[rule.id] ?? {};
    const allowed = baseline[rule.id] ?? {};
    for (const [rel, n] of Object.entries(live)) {
      const max = allowed[rel] ?? 0;
      if (n > max) {
        problems.push({
          kind: "new",
          rule: rule.id,
          rel,
          message: `${rel}: ${n - max} new ${rule.id} violation(s). ${rule.message}`,
        });
      }
    }
    for (const [rel, max] of Object.entries(allowed)) {
      const n = live[rel] ?? 0;
      if (n < max) {
        problems.push({
          kind: "stale",
          rule: rule.id,
          rel,
          message: `${rel}: ${rule.id} baseline is ${max}, live ${n}. Lock in the improvement: node scripts/check-repo-rules.mjs --write`,
        });
      }
    }
  }
  return problems;
}

function baselineFrom(counts) {
  return Object.fromEntries(
    Object.entries(counts).map(([rule, files]) => [
      rule,
      Object.fromEntries(
        Object.entries(files).sort(([a], [b]) => a.localeCompare(b)),
      ),
    ]),
  );
}

function main() {
  const root =
    process.env.BB_REPO_RULES_ROOT ??
    fileURLToPath(new URL("..", import.meta.url));
  const baselinePath = join(root, "scripts", "repo-rules-baseline.json");
  const argv = process.argv.slice(2);
  const baseIndex = argv.indexOf("--base");
  const baseRef = baseIndex >= 0 ? argv[baseIndex + 1] : null;
  const { counts, hits } = scan(root);

  if (argv.includes("--list")) {
    for (const hit of hits) {
      console.log(`${hit.rule}  ${hit.rel}:${hit.line}  ${hit.match}`);
    }
    return 0;
  }

  let committed = {};
  try {
    committed = JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch {
    committed = {};
  }

  if (argv.includes("--write")) {
    const increases = compare(counts, committed).filter(
      (problem) => problem.kind === "new",
    );
    if (increases.length > 0 && !argv.includes("--allow-increase")) {
      for (const problem of increases) console.error(problem.message);
      console.error(
        "\nRefusing to raise the baseline. Fix the violations above instead.",
      );
      return 1;
    }
    mkdirSync(dirname(baselinePath), { recursive: true });
    writeFileSync(
      baselinePath,
      `${JSON.stringify(baselineFrom(counts), null, 2)}\n`,
    );
    console.log(`Wrote ${baselinePath}`);
    return 0;
  }

  const problems = compare(counts, committed);
  if (baseRef) {
    let base = null;
    try {
      base = JSON.parse(
        execFileSync(
          "git",
          ["show", `${baseRef}:scripts/repo-rules-baseline.json`],
          { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        ),
      );
    } catch {
      base = null;
    }
    if (base) {
      for (const problem of compare(counts, base)) {
        if (problem.kind === "new") {
          problems.push({
            ...problem,
            message: `${problem.message} (baseline raised vs ${baseRef})`,
          });
        }
      }
    }
  }
  if (problems.length === 0) {
    console.log("Repo rules: OK");
    return 0;
  }
  const seen = new Set();
  for (const problem of problems) {
    if (seen.has(problem.message)) continue;
    seen.add(problem.message);
    console.error(problem.message);
  }
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
