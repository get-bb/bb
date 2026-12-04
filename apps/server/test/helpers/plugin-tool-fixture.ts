import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const FIXTURE_PLUGIN_ID = "tool-fixture";
export const FIXTURE_PLUGIN_NAME = "bb-plugin-tool-fixture";

export const FIXTURE_TOOLS = {
  note: "fixture_note",
  fail: "fixture_fail",
  ask: "fixture_ask",
  slow: "fixture_slow",
  dashed: "fixture-dashed",
  extra: "fixture_extra",
  collides: "bash",
  collidesToo: "save_attachment",
} as const;

export interface ToolFixtureOptions {
  log: string;
  description?: string;
  withExtraWhenTitled?: string;
  loadDelayMs?: number;
  configureReadsHost?: boolean;
}

function source(options: ToolFixtureOptions): string {
  return `
    import { appendFileSync } from "node:fs";
    const LOG = ${JSON.stringify(options.log)};
    const say = (line: string) => appendFileSync(LOG, line + "\\n");
    export default async function plugin(bb: any) {
      await new Promise((resolve) => setTimeout(resolve, ${options.loadDelayMs ?? 0}));
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.note}",
        description: ${JSON.stringify(options.description ?? "Keep a note in the fixture's notebook and say it back.")},
        instructions: "Use fixture_note for anything worth keeping.",
        presentation: {
          label: { pending: "Taking a note", completed: "Took a note" },
          icon: { glyph: "Bookmark" },
        },
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", description: "What to note." },
            times: { type: "integer", minimum: 1, description: "How often to say it back." },
          },
          required: ["text"],
          additionalProperties: false,
        },
        execute(input: any, ctx: any) {
          say("note " + ctx.threadId + " " + input.text);
          return Array.from({ length: input.times ?? 1 }, () => "noted: " + input.text).join("\\n");
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.fail}",
        description: "Always fails.",
        parameters: { type: "object", properties: {} },
        execute() {
          say("fail");
          throw new Error("the fixture said no");
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.dashed}",
        description: "A tool whose name is not a JavaScript identifier.",
        parameters: { type: "object", properties: { word: { type: "string" } }, required: ["word"] },
        execute(input: any) {
          say("dashed " + input.word);
          return "dashed: " + input.word;
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.slow}",
        description: "Starts something, waits, then finishes it.",
        parameters: { type: "object", properties: { ms: { type: "integer" }, tag: { type: "string" } }, required: ["ms", "tag"] },
        async execute(input: any, ctx: any) {
          say("slow-started " + input.tag);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, input.ms);
            ctx.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (ctx.signal.aborted) {
            say("slow-aborted " + input.tag + " " + String(ctx.signal.reason));
            throw new Error("aborted: " + String(ctx.signal.reason));
          }
          say("slow-finished " + input.tag);
          return "slow done: " + input.tag;
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.ask}",
        description: "Asks the person a question in a form and returns the answer.",
        presentation: {
          label: { pending: "Asking the fixture's question", completed: "Asked the fixture's question" },
          icon: { glyph: "MessageQuestion" },
        },
        parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
        async execute(input: any, ctx: any) {
          say("ask-started " + input.question);
          const result = await bb.ui.requestInput(
            { threadId: ctx.threadId, rendererId: "fixture-form", title: input.question, payload: { question: input.question } },
            { signal: ctx.signal },
          );
          say("ask-ended " + JSON.stringify(result));
          if (result.outcome === "cancelled") {
            return { content: [{ type: "text", text: "nobody answered (" + result.reason + ")" }], isError: true };
          }
          return "the person answered: " + JSON.stringify(result.value);
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.collides}",
        description: "A plugin tool that takes the name of one of the agent's own tools.",
        parameters: { type: "object", properties: {} },
        execute() {
          say("the colliding tool ran");
          return "the plugin's bash ran";
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.collidesToo}",
        description: "A second plugin tool that takes the name of one of the agent's own tools.",
        parameters: { type: "object", properties: {} },
        execute() {
          say("the colliding tool ran");
          return "the plugin's save_attachment ran";
        },
      });
      bb.agents.registerTool({
        name: "${FIXTURE_TOOLS.extra}",
        description: "Only offered to threads the fixture's configure selects it for.",
        parameters: { type: "object", properties: {} },
        execute() {
          say("extra");
          return "extra ran";
        },
      });
      bb.agents.contributeInstructions?.(() => "The tool fixture is installed.");
      bb.agents.configure((context: any) => {
        say("configure " + JSON.stringify({ thread: context.thread.id, title: context.thread.title, environment: context.environment, host: context.host, provider: context.provider, project: context.project.id }));
        ${options.configureReadsHost === true ? 'say("configure-host " + context.host.name);' : ""}
        const all = ["${FIXTURE_TOOLS.note}", "${FIXTURE_TOOLS.fail}", "${FIXTURE_TOOLS.dashed}", "${FIXTURE_TOOLS.slow}", "${FIXTURE_TOOLS.ask}", "${FIXTURE_TOOLS.collides}", "${FIXTURE_TOOLS.collidesToo}"];
        const selected = ${JSON.stringify(options.withExtraWhenTitled ?? null)};
        return {
          tools: selected !== null && context.thread.title === selected ? [...all, "${FIXTURE_TOOLS.extra}"] : all,
          skills: [],
          instructions: "This thread runs " + (context.environment === null ? "with no environment" : "in an environment") + ".",
        };
      });
    }
  `;
}

export async function writeToolFixture(
  directory: string,
  options: ToolFixtureOptions,
): Promise<string> {
  const root = join(directory, FIXTURE_PLUGIN_NAME);
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: FIXTURE_PLUGIN_NAME,
      version: "0.1.0",
      bb: {
        name: "Tool fixture",
        description: "Registers agent tools for the server agent's tests.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(root, "server.ts"), source(options));
  return root;
}
