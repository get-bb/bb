import {
  StreamableHTTPClientTransport,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type RequestId,
} from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const configSchema = z.object({
  url: z.url({ protocol: /^https?$/u }),
  headers: z.record(z.string(), z.string()),
});

export async function runHttpMcpProxy(): Promise<void> {
  const { url, headers } = configSchema.parse(
    JSON.parse(process.env.BB_ACP_MCP_HTTP ?? ""),
  );
  delete process.env.BB_ACP_MCP_HTTP;
  const stdio = new StdioServerTransport();
  const http = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers, redirect: "error" },
  });
  let initializeId: RequestId | undefined;
  const send = (message: Parameters<typeof stdio.send>[0]) =>
    stdio.send(message).catch(() => stdio.close());

  http.onmessage = (message) => {
    if (isJSONRPCResultResponse(message) && message.id === initializeId) {
      initializeId = undefined;
      const version = message.result.protocolVersion;
      if (typeof version === "string") http.setProtocolVersion(version);
    }
    void send(message);
  };
  stdio.onmessage = (message) => {
    if (isJSONRPCRequest(message) && message.method === "initialize")
      initializeId = message.id;
    void http.send(message).catch(() => {
      if (isJSONRPCRequest(message)) {
        void send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: "MCP HTTP request failed" },
        });
      }
    });
  };
  stdio.onclose = () => {
    const deadline = setTimeout(() => {
      void http.close();
    }, 1000);
    deadline.unref();
    void http
      .terminateSession()
      .catch(() => {})
      .finally(() => {
        clearTimeout(deadline);
        void http.close();
      });
  };
  await http.start();
  await stdio.start();
}
