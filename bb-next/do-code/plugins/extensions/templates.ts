/** The kinds of plugin `extension scaffold` can start: each a folder that passes `check` as it is. */
export type ScaffoldKind = "skill" | "panel" | "tools"

const titled = (name: string) =>
  name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/**
 * The files of a new plugin, by path inside its folder. Each kind asks for as little as it
 * can: none of them reaches the network, a secret or a shell, so each can be installed for the
 * thread's owner as it is.
 */
export function scaffoldFiles(name: string, kind: ScaffoldKind): Record<string, string> {
  const base = { id: name, name: titled(name), version: "0.1.0", runtime: "portable" }
  if (kind === "skill") {
    return {
      "bb.manifest.json": json({
        ...base,
        description: "A skill the agent can read when a task calls for it.",
        skills: ["skills"],
      }),
      [`skills/${name}/SKILL.md`]: [
        "---",
        `name: ${name}`,
        "description: Say in one sentence when the agent should read this skill.",
        "---",
        "",
        `# ${titled(name)}`,
        "",
        "Write here what the agent should do, step by step. Files beside this one can be named",
        "from here and are read only when they are needed.",
        "",
      ].join("\n"),
    }
  }
  if (kind === "panel") {
    return {
      "bb.manifest.json": json({
        ...base,
        description: "A page in a tab beside the thread.",
        contributes: {
          ui: [{ slot: "sidePanel.tab", id: "panel", label: titled(name), frame: "./panel.html" }],
        },
      }),
      "panel.html": [
        "<!doctype html>",
        '<html lang="en">',
        "  <head>",
        '    <meta charset="utf-8" />',
        `    <title>${titled(name)}</title>`,
        "    <style>",
        "      body { font: 14px/1.5 system-ui, sans-serif; margin: 16px; }",
        "    </style>",
        "  </head>",
        "  <body>",
        `    <h1>${titled(name)}</h1>`,
        "    <!-- The page is one file, complete in itself. It has no network: no fetch, no",
        "         images or scripts from elsewhere. Everything it shows is written here. -->",
        "    <p>Put the page here.</p>",
        "  </body>",
        "</html>",
        "",
      ].join("\n"),
    }
  }
  const tool = name.replaceAll("-", "_")
  return {
    "bb.manifest.json": json({
      ...base,
      description: "A tool for the agent.",
      permissions: { agent: ["tools"] },
      contributes: {
        tools: [
          {
            name: tool,
            description: "Say what the tool does and when to use it.",
            parameters: {
              type: "object",
              properties: { text: { type: "string", description: "What to work on." } },
              required: ["text"],
            },
          },
        ],
      },
    }),
    "server.ts": [
      "/**",
      " * The plugin's server part: one module that imports nothing, whose default export takes",
      " * `bb`. It runs sandboxed: it can do only what bb.manifest.json states, and a tool it",
      " * offers must be one the manifest names.",
      " */",
      'type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }',
      "type Bb = {",
      "  agent: {",
      "    extend(extension: {",
      "      tools?: { name: string; execute(args: Record<string, unknown>): ToolResult | Promise<ToolResult> }[]",
      "    }): void",
      "  }",
      "}",
      "",
      "export default function server(bb: Bb) {",
      "  bb.agent.extend({",
      "    tools: [",
      "      {",
      `        name: "${tool}",`,
      "        execute: async (args) => ({",
      '          content: [{ type: "text", text: `You said: ${String(args.text)}` }],',
      "        }),",
      "      },",
      "    ],",
      "  })",
      "}",
      "",
    ].join("\n"),
  }
}
