/**
 * A backend for the tests of open routes (docs/protocol/3-live.md, "Open routes"), using one each
 * same way an app would:
 *
 * - `/pictures/<name>?exp=&sig=`: things it serves to `<img>` and nested frames by a link it signed
 *   with a key of its own (`links`). `echo` answers what arrived, and asks for headers the
 *   platform must drop.
 * - `/computers`: a daemon's installer, and a WebSocket that takes only its own bearer token.
 * - `/oauth/provider` stands for another site's sign-in (the tests reach it at another host
 *   name), and `/oauth/return` is where that site sends the browser back.
 */
import { appToken, remoteAddress, serve } from "@bb-box/app-kit";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ServerResponse } from "node:http";
import { doorApi } from "./api.ts";

// Started with DOOR_DOWN, it never comes up: for what the platform answers with no backend.
if (process.env["DOOR_DOWN"] !== undefined) process.exit(1);

const key = randomBytes(32);
/** How many bytes the last upload to `/uploads` brought, however it ended. */
let lastUpload = 0;
const openUrl = process.env["BB_OPEN_URL"]!;
const publicUrl = process.env["BB_PUBLIC_URL"]!;

const signature = (name: string, expires: number) =>
  createHmac("sha256", key).update(`${name}\n${expires}`).digest("base64url");
const signed = (name: string) => {
  const expires = Date.now() + 5 * 60_000;
  return `${openUrl}/pictures/${name}?exp=${expires}&sig=${signature(name, expires)}`;
};
const validSignature = (name: string, query: URLSearchParams) => {
  const expires = Number(query.get("exp"));
  const given = Buffer.from(query.get("sig") ?? "");
  const wanted = Buffer.from(signature(name, expires));
  return (
    Number.isFinite(expires) &&
    expires > Date.now() &&
    given.length === wanted.length &&
    timingSafeEqual(given, wanted)
  );
};

const answer = (
  response: ServerResponse,
  status: number,
  type: string,
  body: string,
  headers = {},
) => {
  response.writeHead(status, { "content-type": type, ...headers });
  response.end(body);
};

const pictures: Record<string, { type: string; body: string }> = {
  "dot.svg": {
    type: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><circle cx="5" cy="5" r="5"/></svg>',
  },
  // A page a nested frame shows; it reports what it could reach.
  "page.html": {
    type: "text/html",
    body: `<!doctype html><title>page</title><p id="said">a page</p><script>
      document.body.dataset.origin = self.origin;
      try { document.cookie; document.body.dataset.cookie = "readable"; }
      catch (error) { document.body.dataset.cookie = "blocked"; }
    </script>`,
  },
  // An SVG with a script, as a malicious upload would be: opened on its own, it must not run as
  // the platform's origin.
  "script.svg": {
    type: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg"><script>
      document.documentElement.setAttribute("data-origin", self.origin);
      fetch("/shell/me").then((r) => document.documentElement.setAttribute("data-me", String(r.status)),
        () => document.documentElement.setAttribute("data-me", "failed"));
    </script></svg>`,
  },
};

let oauthState: string | undefined;
let connected = false;
let cookieSeen = false;

serve(
  doorApi,
  {
    links: () => ({
      picture: signed("dot.svg"),
      page: signed("page.html"),
      script: signed("script.svg"),
      echo: signed("echo"),
      untyped: signed("untyped"),
      unsigned: `${openUrl}/pictures/dot.svg`,
      publicUrl,
      openUrl,
    }),
    "oauth.start": ({ provider }) => {
      oauthState = randomBytes(8).toString("hex");
      const back = encodeURIComponent(`${openUrl}/oauth/return`);
      return {
        url: `${provider}/oauth/provider?state=${oauthState}&redirect_uri=${back}`,
      };
    },
    "oauth.status": () => ({ connected, cookieSeen }),
  },
  {
    open: {
      "/pictures": {
        http: async (request, response, caller, path) => {
          const url = new URL(request.url ?? "/", "http://backend");
          const name = path.slice(1);
          if (request.headers.cookie !== undefined) cookieSeen = true;
          if (!validSignature(name, url.searchParams)) {
            return answer(
              response,
              403,
              "text/plain",
              "That link is not signed, or has expired.",
            );
          }
          if (name === "echo") {
            const chunks: Buffer[] = [];
            for await (const chunk of request as AsyncIterable<Buffer>)
              chunks.push(chunk);
            return answer(
              response,
              200,
              "application/json",
              JSON.stringify({
                caller,
                method: request.method,
                headers: request.headers,
                bytes: Buffer.concat(chunks).length,
              }),
              {
                "set-cookie": "taken=1; Path=/",
                "clear-site-data": '"cookies"',
                "strict-transport-security": "max-age=31536000",
                "alt-svc": 'h3=":4433"',
                nel: '{"report_to":"x","max_age":1}',
                "report-to":
                  '{"group":"x","max_age":1,"endpoints":[{"url":"https://elsewhere"}]}',
                "access-control-allow-origin": "*",
                "service-worker-allowed": "/",
                link: "</x>; rel=preload",
                refresh: "0; url=https://elsewhere",
                "x-content-type-options": "sniff-please",
                "content-security-policy": "img-src 'none'",
                "x-kept": "dropped now",
                "x-robots-tag": "noindex",
                "x-accel-redirect": "/internal/secret",
                "x-accel-expires": "3600",
                "x-accel-buffering": "no",
                // Named by Connection: a header for the next hop only, never passed.
                connection: "keep-alive, x-request-id",
                "x-request-id": "r1",
                etag: '"e1"',
              },
            );
          }
          if (name === "untyped") {
            response.writeHead(200);
            return void response.end("<script>no type</script>");
          }
          const picture = Object.hasOwn(pictures, name)
            ? pictures[name]
            : undefined;
          if (picture === undefined)
            return answer(response, 404, "text/plain", "No such thing.");
          answer(response, 200, picture.type, picture.body);
        },
      },
      "/computers": {
        http: (request, response, caller, path) => {
          // Answers at once, without reading what is being sent.
          if (path === "/early")
            return answer(response, 200, "text/plain", "early");
          // An app's own sign-in, asked for in each way a challenge can be written.
          const challenges: Record<string, string | string[]> = {
            "/bearer":
              'Bearer realm="door", error="invalid_token", error_description="a, b"',
            "/basic": 'Basic realm="door"',
            "/mixed": 'Bearer realm="door", Basic realm="door"',
            "/twice": ['Bearer realm="door"', "Negotiate"],
            // Not a list of challenges at all: no scheme, or something after the parameters.
            "/schemeless": 'realm="door"',
            "/trailing": 'Bearer realm="door" Basic',
          };
          if (Object.hasOwn(challenges, path)) {
            response.writeHead(401, { "www-authenticate": challenges[path]! });
            return void response.end();
          }
          // Its own BB_APP_TOKEN, for the test that it never comes back in to an open route.
          if (path === "/own-token")
            return answer(response, 200, "text/plain", appToken());
          // Answers any method itself, with CORS headers of its own the platform must drop.
          if (path === "/cors") {
            response.writeHead(200, {
              "content-type": "text/plain",
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "PUT",
            });
            return void response.end(`backend ${request.method}`);
          }
          // What reached it, for the tests of what is passed on.
          if (path === "/headers") {
            return answer(
              response,
              200,
              "application/json",
              JSON.stringify(request.headers),
            );
          }
          // Starts its answer and holds it open, reading nothing, for longer than the platform
          // waits for a body.
          // Reads the whole request and never answers.
          if (path === "/silent") return void request.resume();
          if (path === "/hold") {
            response.writeHead(200, { "content-type": "text/plain" });
            response.write("started\n");
            const end = setTimeout(() => response.end("ended\n"), 40_000);
            response.on("close", () => clearTimeout(end));
            return;
          }
          if (path !== "/install.sh")
            return answer(response, 404, "text/plain", "No such thing.");
          answer(
            response,
            200,
            "text/x-shellscript",
            `#!/bin/sh\nconnect ${openUrl}/computers\n`,
          );
        },
        // A daemon's WebSocket: only with this computer's own token.
        allow: (request) =>
          request.headers.authorization === "Bearer computer-secret",
        websocket: (socket, caller, path, request) => {
          socket.send(
            JSON.stringify({
              caller,
              path,
              cookie: request.headers.cookie ?? null,
              protocols: request.headers["sec-websocket-protocol"] ?? null,
              remote: remoteAddress(request) ?? null,
              hello: true,
            }),
          );
          socket.on("message", (data, binary) => socket.send(data, { binary }));
        },
      },
      // Declared with a body of up to 25 MB, and readable across origins. `/uploads` answers
      // how many bytes came, once all have. `/uploads/first` starts its answer as soon as 2 MB
      // have, saying so, and ends it when the rest has come. `/uploads/stuck` takes the body and
      // never answers. `/uploads/last` says how many bytes the last upload brought. `/uploads/file`
      // is a file (`304` to its ETag), with CORS headers of the backend's own that the platform
      // must drop; a preflight that reached it would say "backend".
      "/uploads": {
        http: (request, response, caller, path) => {
          if (path === "/last") {
            return answer(
              response,
              200,
              "application/json",
              JSON.stringify({ bytes: lastUpload }),
            );
          }
          if (path === "/file") {
            if (request.headers["if-none-match"] === '"f1"') {
              response.writeHead(304, {
                etag: '"f1"',
                "access-control-allow-origin": "https://elsewhere.example",
              });
              return void response.end();
            }
            response.writeHead(200, {
              etag: '"f1"',
              "content-type": "text/plain",
              "content-length": "16",
              "content-disposition": 'attachment; filename="notes.txt"',
              "access-control-allow-origin": "https://elsewhere.example",
              "access-control-allow-credentials": "true",
              "access-control-expose-headers": "X-Secret",
              "x-secret": "not for the page",
            });
            return void response.end("the file's bytes");
          }
          if (request.method === "OPTIONS")
            return answer(response, 200, "text/plain", "backend");
          let bytes = 0;
          lastUpload = 0;
          request.on("data", (chunk: Buffer) => {
            const before = bytes;
            bytes += chunk.length;
            lastUpload = bytes;
            if (
              path === "/first" &&
              before < 2 * 1024 * 1024 &&
              bytes >= 2 * 1024 * 1024
            ) {
              response.writeHead(200, { "content-type": "text/plain" });
              response.write(`first ${bytes}\n`);
            }
          });
          if (path === "/stuck") return; // reads it all (above), and never answers
          request.on("end", () =>
            path === "/first"
              ? response.end(`all ${bytes}\n`)
              : answer(
                  response,
                  200,
                  "application/json",
                  JSON.stringify({ bytes }),
                ),
          );
        },
      },
      "/oauth": {
        http: (request, response, caller, path) => {
          const url = new URL(request.url ?? "/", "http://backend");
          if (request.headers.cookie !== undefined) cookieSeen = true;
          if (path === "/provider") {
            // "Another site": it sends the browser back where it was told, if that is the door.
            const back = url.searchParams.get("redirect_uri") ?? "";
            if (!back.startsWith(`${openUrl}/oauth/`)) {
              return answer(
                response,
                400,
                "text/plain",
                "Not a known return address.",
              );
            }
            const state = url.searchParams.get("state") ?? "";
            response.writeHead(302, {
              location: `${back}?code=c0de&state=${state}`,
            });
            return void response.end();
          }
          if (path === "/return") {
            if (
              oauthState === undefined ||
              url.searchParams.get("state") !== oauthState
            ) {
              return answer(
                response,
                400,
                "text/plain",
                "This sign-in was not started here.",
              );
            }
            oauthState = undefined;
            connected = url.searchParams.get("code") === "c0de";
            // On into the app, on the platform's own address.
            response.writeHead(302, {
              location: `${publicUrl}/a/door/connected`,
            });
            return void response.end();
          }
          answer(response, 404, "text/plain", "No such thing.");
        },
      },
    },
  },
);
