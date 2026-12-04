// A model provider of the test's own, for signing in to one from the page: the backend loads
// the stand-in provider of its own tests (`apps/do-code/test/stand-in-provider.ts`, through
// `DOCODE_TEST_MODEL_PROVIDERS`) in place of the real ones, and it talks only to this server.
// Its sign-in page shows a code to paste back, with a `#` in it as Claude's has; its token
// endpoint takes that code; a completion with its token, or with the workspace's key, answers.
// No test reaches a real provider.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

/** The code the stand-in's sign-in page shows: the code and its state, as Claude's does. */
export const STAND_IN_CODE = "stand-in-code#stand-in-state";
/** A key the workspace is signed in with. */
export const STAND_IN_KEY = "sk-stand-in-workspace";
/** What a completion answers. */
export const STAND_IN_ANSWER = "The stand-in answers.";
const ACCESS = "stand-in-access";

export type StandIn = {
  /** What the backend needs to load the stand-in and reach this server. */
  readonly env: Record<string, string>;
  /** The bearer of each completion asked for. */
  readonly completions: string[];
  close(): Promise<void>;
};

export async function startStandIn(): Promise<StandIn> {
  const completions: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const json = (data: unknown, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(data));
      };
      if (request.url === "/authorize") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return response.end(
          `<!doctype html><title>Stand-in sign-in</title><p>Copy this code: <code id="code">${STAND_IN_CODE}</code></p>`,
        );
      }
      if (request.url === "/token") {
        const asked = JSON.parse(body) as Record<string, string>;
        if (
          asked["grant_type"] === "authorization_code" &&
          asked["code"] === STAND_IN_CODE
        )
          return json({
            access_token: ACCESS,
            refresh_token: "stand-in-refresh",
            expires_in: 3600,
          });
        return json({ error: "invalid_grant" }, 400);
      }
      if (request.url === "/complete") {
        const bearer = (request.headers.authorization ?? "").replace(
          /^Bearer /,
          "",
        );
        completions.push(bearer);
        if (bearer !== ACCESS && bearer !== STAND_IN_KEY)
          return json({ error: "no" }, 401);
        response.writeHead(200, { "content-type": "text/plain" });
        return response.end(STAND_IN_ANSWER);
      }
      response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    env: {
      DOCODE_TEST_MODEL_PROVIDERS: fileURLToPath(
        new URL(
          "../../../../../apps/do-code/test/stand-in-provider.ts",
          import.meta.url,
        ),
      ),
      DOCODE_TEST_STAND_IN_URL: `http://127.0.0.1:${port}`,
    },
    completions,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
