// Spike: one origin, an app document sandboxed by a response header (opaque origin).
import { createServer } from "node:http";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
};
const shell = `<!doctype html><title>shell</title><iframe id=f src="/apps/hello/" style="width:600px;height:300px"></iframe>
<script>
window.results = null;
const f = document.getElementById("f");
window.addEventListener("message", (e) => {
  if (e.source !== f.contentWindow) return;
  if (e.data.type === "ready") f.contentWindow.postMessage({ type: "token", token: "tok-123" }, "*");
  if (e.data.type === "results") window.results = { ...e.data.results, originSeenByShell: e.origin };
});
</script>`;
const app = `<!doctype html><title>app</title><div id=out></div><script type="module" src="/apps/hello/main.js"></script>`;
const main = `
const r = { origin: self.origin };
try { localStorage.setItem("a", "1"); r.localStorage = "ok"; } catch (e) { r.localStorage = e.name; }
try { r.cookie = document.cookie === "" ? "empty" : "has"; } catch (e) { r.cookie = e.name; }
try { history.pushState(null, "", "/apps/hello/thread/1"); r.pushState = location.pathname; } catch (e) { r.pushState = e.name + ": " + e.message; }
try { location.hash = "#/thread/2"; r.hash = location.hash; } catch (e) { r.hash = e.name; }
try { const m = await import("/apps/hello/dep.js"); r.dynamicImport = m.x; } catch (e) { r.dynamicImport = e.name; }
const token = await new Promise((res) => {
  if (parent === self) return res("top-level-no-shell");
  addEventListener("message", (e) => e.data.type === "token" && res(e.data.token));
  parent.postMessage({ type: "ready" }, "*");
});
r.token = token;
try {
  const resp = await fetch("/api/stream", { headers: { authorization: "Bearer " + token } });
  const reader = resp.body.getReader(); const dec = new TextDecoder(); const chunks = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(dec.decode(value)); }
  r.stream = chunks.length + " chunks: " + chunks.join("").replace(/\\n/g, " ").trim();
} catch (e) { r.stream = e.name + ": " + e.message; }
try { const resp = await fetch("/api/whoami"); r.cookieSentWithoutToken = (await resp.json()).cookie; } catch (e) { r.cookieSentWithoutToken = e.name; }
document.getElementById("out").textContent = JSON.stringify(r);
window.results = r;
if (parent !== self) parent.postMessage({ type: "results", results: r }, "*");
`;
createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  if (url.pathname === "/")
    return res
      .writeHead(200, {
        "content-type": "text/html",
        "set-cookie": "session=secret; HttpOnly; SameSite=Lax; Path=/",
      })
      .end(shell);
  if (url.pathname === "/apps/hello/main.js")
    return res
      .writeHead(200, { "content-type": "text/javascript", ...cors })
      .end(main);
  if (url.pathname === "/apps/hello/dep.js")
    return res
      .writeHead(200, { "content-type": "text/javascript", ...cors })
      .end("export const x = 'loaded'");
  if (url.pathname.startsWith("/apps/hello/"))
    return res
      .writeHead(200, {
        "content-type": "text/html",
        "content-security-policy": "sandbox allow-scripts allow-forms",
      })
      .end(app);
  if (url.pathname === "/api/whoami")
    return res
      .writeHead(200, { "content-type": "application/json", ...cors })
      .end(
        JSON.stringify({
          cookie: req.headers.cookie ? "sent" : "not sent",
          origin: req.headers.origin ?? null,
        }),
      );
  if (url.pathname === "/api/stream") {
    res.writeHead(200, { "content-type": "text/event-stream", ...cors });
    for (let i = 0; i < 3; i++) {
      res.write(
        `data: ${i} auth=${req.headers.authorization} origin=${req.headers.origin}\n\n`,
      );
      await new Promise((r) => setTimeout(r, 150));
    }
    return res.end();
  }
  res.writeHead(404).end();
}).listen(20891, "127.0.0.1", () => console.log("listening"));
