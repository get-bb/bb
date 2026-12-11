import { createServer } from "node:http";
import { collectGarbage } from "../testing/harness.js";
import { afterEach, describe, expect, it } from "vitest";
import { SignInError } from "./errors.js";
import { addressKind, classifyAddress, createAddressGuard } from "./guard.js";

const at =
  (addresses: Record<string, string[]>) =>
  async (hostname: string): Promise<string[]> =>
    addresses[hostname] ?? [];

describe("the addresses a sign-in may reach", () => {
  it("sorts addresses into public, this machine, private and never", () => {
    expect(classifyAddress("93.184.216.34")).toBe("public");
    expect(classifyAddress("127.0.0.1")).toBe("loopback");
    expect(classifyAddress("::1")).toBe("loopback");
    expect(classifyAddress("10.1.2.3")).toBe("private");
    expect(classifyAddress("172.20.0.1")).toBe("private");
    expect(classifyAddress("192.168.1.1")).toBe("private");
    expect(classifyAddress("100.100.1.1")).toBe("private");
    expect(classifyAddress("fd12::1")).toBe("private");
    expect(classifyAddress("169.254.169.254")).toBe("blocked");
    expect(classifyAddress("fe80::1")).toBe("blocked");
    expect(classifyAddress("0.0.0.0")).toBe("blocked");
    expect(classifyAddress("::ffff:10.0.0.1")).toBe("private");
    expect(classifyAddress("::ffff:a00:1")).toBe("private");
    expect(classifyAddress("::ffff:169.254.169.254")).toBe("blocked");
    expect(classifyAddress("::ffff:a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("::FFFF:A9FE:A9FE")).toBe("blocked");
    expect(classifyAddress("::ffff:7f00:1")).toBe("loopback");
    expect(classifyAddress("::ffff:5db8:d822")).toBe("public");
    expect(classifyAddress("0:0:0:0:0:ffff:a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("0000:0000:0000:0000:0000:ffff:7f00:0001")).toBe(
      "loopback",
    );
    expect(classifyAddress("0:0:0:0:0:ffff:169.254.169.254")).toBe("blocked");
    expect(classifyAddress("0:0:0:0:0:0:0:1")).toBe("loopback");
    expect(classifyAddress("0:0:0:0:0:0:0:0")).toBe("blocked");
    expect(classifyAddress("fd00:0ec2::254")).toBe("blocked");
    expect(classifyAddress("::169.254.169.254")).toBe("blocked");
    expect(classifyAddress("::7f00:1")).toBe("loopback");
    expect(classifyAddress("::ffff:0:169.254.169.254")).toBe("blocked");
    expect(classifyAddress("::ffff:0:a9fe:a9fe")).toBe("blocked");
    expect(classifyAddress("::1%lo0")).toBe("loopback");
    expect(classifyAddress("fe80::1%eth0")).toBe("blocked");
    expect(classifyAddress("::ffff:127.0.0.1%eth0")).toBe("loopback");
    expect(classifyAddress("not an address")).toBe("blocked");
  });

  it("takes the worst address a name resolves to", async () => {
    const resolve = at({
      "public.example": ["93.184.216.34"],
      "mixed.example": ["93.184.216.34", "10.0.0.1"],
      "metadata.example": ["93.184.216.34", "169.254.169.254"],
    });
    expect(await addressKind("public.example", resolve)).toBe("public");
    expect(await addressKind("mixed.example", resolve)).toBe("private");
    expect(await addressKind("metadata.example", resolve)).toBe("blocked");
    expect(await addressKind("nowhere.example", resolve)).toBe("blocked");
    expect(await addressKind("app.localhost", resolve)).toBe("loopback");
    expect(await addressKind("[::1]", resolve)).toBe("loopback");
  });

  it("lets a public server send bb only to public https addresses", async () => {
    const reached: string[] = [];
    const guard = createAddressGuard({
      serverUrl: "https://mcp.example/mcp",
      resolve: at({
        "mcp.example": ["93.184.216.34"],
        "auth.example": ["93.184.216.35"],
        "intranet.example": ["10.0.0.8"],
      }),
      fetch: async (resource) => {
        reached.push(String(resource));
        return new Response("ok");
      },
    });
    await guard.fetch("https://auth.example/token");
    for (const address of [
      "http://auth.example/token",
      "https://intranet.example/token",
      "http://127.0.0.1:8080/token",
      "http://169.254.169.254/latest/meta-data",
      "https://user:pass@auth.example/token",
      "file:///etc/passwd",
    ]) {
      await expect(guard.fetch(address)).rejects.toBeInstanceOf(SignInError);
    }
    expect(reached).toEqual(["https://auth.example/token"]);
  });

  it("classifies WHATWG URL-normalized IPv4-mapped IPv6 literals", async () => {
    const reached: string[] = [];
    const guard = createAddressGuard({
      serverUrl: "https://mcp.example/mcp",
      resolve: at({
        "mcp.example": ["93.184.216.34"],
      }),
      fetch: async (resource) => {
        reached.push(String(resource));
        return new Response("ok");
      },
    });
    const publicMapped = new URL("https://[::ffff:93.184.216.34]/token");
    await expect(guard.check(publicMapped)).resolves.toBeUndefined();
    await expect(guard.fetch(publicMapped)).resolves.toHaveProperty(
      "status",
      200,
    );
    for (const raw of [
      "https://[::ffff:169.254.169.254]/latest/meta-data",
      "https://[::ffff:127.0.0.1]/token",
      "https://[::ffff:10.0.0.1]/token",
    ]) {
      const url = new URL(raw);
      await expect(guard.check(url)).rejects.toBeInstanceOf(SignInError);
      await expect(guard.fetch(url)).rejects.toBeInstanceOf(SignInError);
    }
    expect(reached).toEqual([publicMapped.href]);
  });

  it("lets a server on this machine or network use its own neighbours, never the metadata address", async () => {
    const guard = createAddressGuard({
      serverUrl: "http://127.0.0.1:3000/mcp",
      resolve: at({}),
      fetch: async () => new Response("ok"),
    });
    expect((await guard.fetch("http://127.0.0.1:9000/token")).status).toBe(200);
    expect((await guard.fetch("http://10.0.0.8/token")).status).toBe(200);
    await expect(
      guard.fetch("http://169.254.169.254/latest"),
    ).rejects.toBeInstanceOf(SignInError);
  });

  it("does not follow redirects by itself and cuts off an endless answer", async () => {
    const seen: (RequestRedirect | undefined)[] = [];
    const guard = createAddressGuard({
      serverUrl: "http://127.0.0.1:3000/mcp",
      resolve: at({}),
      fetch: async (_resource, init) => {
        seen.push(init?.redirect);
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new Uint8Array(256 * 1024));
            },
          }),
        );
      },
    });
    const response = await guard.fetch("http://127.0.0.1:9000/metadata");
    expect(seen).toEqual(["manual"]);
    await expect(response.arrayBuffer()).rejects.toBeInstanceOf(SignInError);
  });

  const servers: ReturnType<typeof createServer>[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => {
              resolve();
            });
          }),
      ),
    );
  });

  it("without a test fetch, pins the connection to the checked address instead of resolving again", async () => {
    const received: { method: string; host: string; body: string }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          method: req.method ?? "",
          host: req.headers.host ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("pinned-ok");
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("expected tcp server address");
    }
    const port = addr.port;

    let lookups = 0;
    const guard = createAddressGuard({
      serverUrl: "http://127.0.0.1:3000/mcp",
      resolve: async (hostname) => {
        if (hostname !== "rebind.example") return [];
        lookups += 1;
        return lookups === 1 ? ["127.0.0.1"] : ["169.254.169.254"];
      },
    });

    const response = await guard.fetch(`http://rebind.example:${port}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=authorization_code",
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("pinned-ok");
    expect(lookups).toBe(1);
    expect(received).toEqual([
      {
        method: "POST",
        host: `rebind.example:${port}`,
        body: "grant_type=authorization_code",
      },
    ]);
  });

  it("still aborts a streamed request after its response arrived and memory was collected", async () => {
    let closed = false;
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      req.socket.on("close", () => {
        closed = true;
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("expected tcp server address");
    }
    const guard = createAddressGuard({
      serverUrl: "http://127.0.0.1:3000/mcp",
      resolve: at({}),
    });
    const abort = new AbortController();
    const response = await guard.send(`http://127.0.0.1:${addr.port}/mcp`, {
      method: "POST",
      body: "{}",
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    await collectGarbage();
    abort.abort();
    await expect.poll(() => closed).toBe(true);
  });
});
