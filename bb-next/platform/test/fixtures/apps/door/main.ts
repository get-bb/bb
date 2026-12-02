/**
 * A backend for the tests of open routes (docs/protocol/3-live.md, "Open routes"), using one each
 * way Do Code will:
 *
 * - `/pictures/<name>?exp=&sig=`: things it serves to `<img>` and nested frames by a link it signed
 *   with a key of its own (`links`). `echo` answers what arrived, and asks for headers the
 *   platform must drop.
 * - `/computers`: a daemon's installer, and a WebSocket that takes only its own bearer token.
 * - `/oauth/provider` stands for another site's sign-in (the tests reach it at another host
 *   name), and `/oauth/return` is where that site sends the browser back.
 */
import { serve } from "@bb-next/app-kit";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ServerResponse } from "node:http";
import { doorApi } from "./api.ts";

const key = randomBytes(32);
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
      return { url: `${provider}/oauth/provider?state=${oauthState}&redirect_uri=${back}` };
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
            return answer(response, 403, "text/plain", "That link is not signed, or has expired.");
          }
          if (name === "echo") {
            const chunks: Buffer[] = [];
            for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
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
                "report-to": '{"group":"x","max_age":1,"endpoints":[{"url":"https://elsewhere"}]}',
                "access-control-allow-origin": "*",
                "service-worker-allowed": "/",
                link: "</x>; rel=preload",
                refresh: "0; url=https://elsewhere",
                "x-content-type-options": "sniff-please",
                "content-security-policy": "img-src 'none'",
                "x-kept": "kept",
                "x-accel-redirect": "/internal/secret",
                etag: '"e1"',
              },
            );
          }
          if (name === "untyped") {
            response.writeHead(200);
            return void response.end("<script>no type</script>");
          }
          const picture = Object.hasOwn(pictures, name) ? pictures[name] : undefined;
          if (picture === undefined) return answer(response, 404, "text/plain", "No such thing.");
          answer(response, 200, picture.type, picture.body);
        },
      },
      "/computers": {
        http: (request, response, caller, path) => {
          if (path !== "/install.sh") return answer(response, 404, "text/plain", "No such thing.");
          answer(response, 200, "text/x-shellscript", `#!/bin/sh\nconnect ${openUrl}/computers\n`);
        },
        // A daemon's WebSocket: only with this computer's own token.
        allow: (request) => request.headers.authorization === "Bearer computer-secret",
        websocket: (socket, caller, path, request) => {
          socket.send(
            JSON.stringify({ caller, path, cookie: request.headers.cookie ?? null, hello: true }),
          );
          socket.on("message", (data, binary) => socket.send(data, { binary }));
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
              return answer(response, 400, "text/plain", "Not a known return address.");
            }
            const state = url.searchParams.get("state") ?? "";
            response.writeHead(302, { location: `${back}?code=c0de&state=${state}` });
            return void response.end();
          }
          if (path === "/return") {
            if (oauthState === undefined || url.searchParams.get("state") !== oauthState) {
              return answer(response, 400, "text/plain", "This sign-in was not started here.");
            }
            oauthState = undefined;
            connected = url.searchParams.get("code") === "c0de";
            // On into the app, on the platform's own address.
            response.writeHead(302, { location: `${publicUrl}/a/door/connected` });
            return void response.end();
          }
          answer(response, 404, "text/plain", "No such thing.");
        },
      },
    },
  },
);
