import { McpServer } from "@modelcontextprotocol/server";
import {
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

function build() {
  const server = new McpServer(
    { name: "fake-stdio", version: "1.0.0" },
    { capabilities: { tools: { listChanged: true } } },
  );
  const text = (value) => ({ content: [{ type: "text", text: value }] });

  server.registerTool(
    "echo",
    {
      description: "Echo text back.",
      inputSchema: z.object({ text: z.string() }),
    },
    ({ text: value }) => text(`echo: ${value}`),
  );
  server.registerTool(
    "env",
    {
      description: "Read an environment variable.",
      inputSchema: z.object({ name: z.string() }),
    },
    ({ name }) => text(process.env[name] ?? "<unset>"),
  );
  server.registerTool(
    "cwd",
    { description: "The working directory.", inputSchema: z.object({}) },
    () => text(process.cwd()),
  );
  server.registerTool(
    "complain",
    {
      description: "Write a line to stderr.",
      inputSchema: z.object({ line: z.string() }),
    },
    ({ line }) => {
      process.stderr.write(`${line}\n`);
      return text("complained");
    },
  );
  server.registerTool(
    "wait",
    {
      description: "Answer after a while.",
      inputSchema: z.object({ ms: z.number() }),
    },
    async ({ ms }) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return text("waited");
    },
  );
  server.registerTool(
    "crash",
    { description: "Exit at once.", inputSchema: z.object({}) },
    () => {
      process.stderr.write("crashing on purpose\n");
      process.exit(3);
    },
  );

  server.registerResource(
    "greeting",
    "fixture://greeting",
    { description: "A fixed greeting.", mimeType: "text/plain" },
    (uri) => ({
      contents: [
        { uri: uri.href, mimeType: "text/plain", text: "hello from stdio" },
      ],
    }),
  );
  server.registerPrompt("greet", { description: "Greets." }, () => ({
    messages: [
      { role: "user", content: { type: "text", text: "greetings from stdio" } },
    ],
  }));
  return server;
}

process.stderr.write(
  `fake-stdio started with ${process.argv.slice(2).join(" ")}\n`,
);
if (process.argv.includes("--exit-at-once")) process.exit(7);
if (process.argv.includes("--modern")) serveStdio(build);
else await build().connect(new StdioServerTransport());
