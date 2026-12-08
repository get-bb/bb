/**
 * Sign-in for MCP clients, the whole trip, in Chromium, with the official SDK's client and its
 * OAuth support, given only `<platform>/mcp`: it finds where to sign in, becomes known (by
 * registering, or by the document at its https id), sends a browser to the shell's page, where the
 * person signs in (with a password, or through GitHub) and approves or denies; then it turns the
 * code in, lists the tools, calls one, and refreshes when its access token runs out. And the
 * client in Settings, ended there.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { createServer, type Server } from "node:http";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { engines } from "./engines.ts";
import { type StandIn, standInGitHub } from "./github.ts";
import { standInDocuments } from "./oauth.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  packageDir,
  type Person,
  startPlatform,
  withTwo,
} from "./platform.ts";

/** A native client's redirect: a listener on this computer, on a port it picked. */
const listenForCode = async () => {
  let resolve!: (query: URLSearchParams) => void;
  const arrived = new Promise<URLSearchParams>((r) => (resolve = r));
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/plain" }).end("Done.");
    resolve(url.searchParams);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    arrived,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
};

/** The SDK's provider, kept in memory, as a client keeps it on its disk. */
class Provider implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  saved: OAuthTokens | undefined;
  verifier = "";
  authorizationUrl: URL | undefined;
  clientMetadataUrl?: string;
  private readonly redirect: string;
  constructor(redirect: string, clientMetadataUrl?: string) {
    this.redirect = redirect;
    if (clientMetadataUrl !== undefined)
      this.clientMetadataUrl = clientMetadataUrl;
  }
  get redirectUrl() {
    return this.redirect;
  }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "SDK client",
      redirect_uris: [this.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

const open: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close().catch(() => {});
  await cleanUp();
});

let github: StandIn;
beforeAll(async () => {
  github = await standInGitHub();
});
afterAll(async () => {
  await github?.close();
});

describe.runIf(engines.includes("chromium"))(
  "an MCP client signs in, in a browser",
  () => {
    let browser: Browser | undefined;
    afterAll(async () => {
      await browser?.close();
    });
    const newPage = async (person?: Person, url?: string) => {
      browser ??= await chromium.launch();
      const context = await browser.newContext();
      await context.route("https://github.com/**", (route) => {
        const at = new URL(route.request().url());
        return route.fulfill({
          status: 302,
          headers: {
            location: `${github.url}/github.com${at.pathname}${at.search}`,
          },
        });
      });
      if (person !== undefined)
        await context.addCookies(
          [...person.cookies].map(([name, value]) => ({
            name,
            value,
            url: url!,
          })),
        );
      open.push(() => context.close());
      return context.newPage();
    };

    /** Connects the SDK's client: the first try sends the browser, as a client opens it. */
    const firstTry = async (mcp: string, provider: Provider) => {
      const client = new Client({ name: "sdk-test", version: "1" });
      await expect(
        client.connect(
          new StreamableHTTPClientTransport(new URL(mcp), {
            authProvider: provider,
          }),
        ),
      ).rejects.toThrow(/Unauthorized/);
      expect(provider.authorizationUrl).toBeDefined();
      return provider.authorizationUrl!;
    };

    /** Turns the code in and connects for real. */
    const connected = async (mcp: string, provider: Provider, code: string) => {
      const transport = new StreamableHTTPClientTransport(new URL(mcp), {
        authProvider: provider,
      });
      await transport.finishAuth(code);
      const client = new Client({ name: "sdk-test", version: "1" });
      await client.connect(transport);
      open.push(() => client.close());
      return client;
    };

    const approve = async (page: Page) => {
      await page.getByRole("button", { name: "Approve" }).click();
    };

    test("registered: signs in on the page with a password, approves, lists the tools, calls one, refreshes; Settings lists it and ends it", async () => {
      const { platform } = await withTwo({
        apps: appsDir(fixture("apps", "minter")),
        env: { BB_BOX_MCP_ACCESS_SECONDS: "2" },
      });
      await platform.waitFor(/\[minter\] ready on/);
      const mcp = `${platform.url}/mcp`;
      const back = await listenForCode();
      open.push(back.close);
      const provider = new Provider(back.redirectUrl);
      const authorizationUrl = await firstTry(mcp, provider);
      // It registered, and asks for this box's MCP server by name.
      expect(provider.info?.client_id).toMatch(/^oc_/);
      expect(authorizationUrl.searchParams.get("resource")).toBe(mcp);
      expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
        "S256",
      );

      // A browser that is not signed in: the page asks for that first, then the question.
      const page = await newPage();
      await page.goto(authorizationUrl.href);
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      await page
        .getByText("An MCP client asks to connect. Sign in to answer it.")
        .waitFor();
      expect(new URL(page.url()).pathname).toMatch(/^\/approve\//);
      await page.getByLabel("Email").fill("ada@example.com");
      await page.getByLabel("Password").fill("correct horse");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page
        .getByRole("heading", { name: "Connect SDK client?" })
        .waitFor();
      const facts = page.locator("[data-approve]");
      await facts.getByText("(its own word, not checked)").waitFor();
      expect(await facts.locator("[data-redirect-host]").textContent()).toBe(
        "127.0.0.1, a program on this computer",
      );
      await page
        .getByText("Any program on this computer can listen there.", {
          exact: false,
        })
        .waitFor();
      await page.getByText("Signed in as Ada (ada@example.com)").waitFor();
      await approve(page);

      // Sent back to the client, with the code, its state and the issuer.
      const query = await back.arrived;
      expect(query.get("iss")).toBe(platform.url);
      const client = await connected(mcp, provider, query.get("code")!);
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual([
        "list_apis",
        "describe_api",
        "call_operation",
      ]);
      const whoami = () =>
        client.callTool({
          name: "call_operation",
          arguments: { api: "test.bb.minter", operation: "whoami" },
        });
      expect((await whoami()).structuredContent).toMatchObject({
        name: "Ada",
        via: "personal",
        app: "box",
      });

      // Its access token runs out; the next call is refused, and the SDK refreshes by itself.
      const before = provider.saved!;
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect((await whoami()).structuredContent).toMatchObject({ name: "Ada" });
      expect(provider.saved!.access_token).not.toBe(before.access_token);
      expect(provider.saved!.refresh_token).not.toBe(before.refresh_token);

      // In Settings: its name, where it goes back, when approved, used today; ended there.
      await page.goto(`${platform.url}/settings/mcp-clients`);
      const section = page.getByRole("region", { name: "MCP clients" });
      const row = section.locator("[data-client-row]");
      await row.getByText("SDK client", { exact: true }).waitFor();
      await row
        .getByText("Sends back to 127.0.0.1, a program on this computer")
        .waitFor();
      await row.getByText("last used today", { exact: false }).waitFor();
      expect(
        await section
          .getByRole("textbox", { name: "MCP address" })
          .inputValue(),
      ).toBe(mcp);
      await row.getByRole("button", { name: "End SDK client" }).click();
      const question = page.getByRole("alertdialog");
      await question.getByText("It stops working at once").waitFor();
      await question.getByRole("button", { name: "End client" }).click();
      await row.waitFor({ state: "detached" });
      await section.getByText("No clients yet.").waitFor();
      // Refused now, refresh and all: the SDK is told to start again.
      await expect(whoami()).rejects.toThrow();
    });

    test.skipIf(packageDir !== undefined)(
      "known by its document: the SDK sends its https id, the page says where it is described",
      async () => {
        const documents = await standInDocuments();
        open.push(documents.close);
        const { platform, ada } = await withTwo({
          apps: appsDir(),
          clientMetadata: documents.url,
        });
        const back = await listenForCode();
        open.push(back.close);
        const id = "https://client.example/oauth/sdk-client.json";
        documents.publish(id, {
          client_id: id,
          client_name: "SDK client by document",
          redirect_uris: ["http://127.0.0.1/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
        const provider = new Provider(back.redirectUrl, id);
        const authorizationUrl = await firstTry(
          `${platform.url}/mcp`,
          provider,
        );
        expect(authorizationUrl.searchParams.get("client_id")).toBe(id);
        const page = await newPage(ada, platform.url);
        await page.goto(authorizationUrl.href);
        await page
          .getByRole("heading", { name: "Connect SDK client by document?" })
          .waitFor();
        await page.getByText("client.example", { exact: true }).waitFor();
        await approve(page);
        const client = await connected(
          `${platform.url}/mcp`,
          provider,
          (await back.arrived).get("code")!,
        );
        expect((await client.listTools()).tools).toHaveLength(3);
      },
    );

    test.skipIf(packageDir !== undefined)(
      "through GitHub on the page, back to the same question; Deny tells the client no",
      async () => {
        const platform = await startPlatform({ github, apps: appsDir() });
        github.add({
          id: 9101,
          login: "octo-ada",
          name: "Ada Lovelace",
          emails: [
            { email: "ada@users.example", primary: true, verified: true },
          ],
        });
        // The owner, by the setup link through GitHub.
        const setup = await newPage();
        await setup.goto(`${platform.url}/setup/${platform.setupToken}`);
        github.as("octo-ada");
        await setup
          .getByRole("button", { name: "Continue with GitHub" })
          .click();
        await setup.getByRole("link", { name: "Authorize" }).click();
        await setup.getByRole("heading", { name: "Recent" }).waitFor();

        const back = await listenForCode();
        open.push(back.close);
        const provider = new Provider(back.redirectUrl);
        const authorizationUrl = await firstTry(
          `${platform.url}/mcp`,
          provider,
        );
        // Another browser, signed out: through GitHub, and back to the question.
        const page = await newPage();
        await page.goto(authorizationUrl.href);
        const asked = new URL(page.url()).pathname;
        await page
          .getByRole("button", { name: "Continue with GitHub" })
          .click();
        await page.getByRole("link", { name: "Authorize" }).click();
        await page
          .getByRole("heading", { name: "Connect SDK client?" })
          .waitFor();
        expect(new URL(page.url()).pathname).toBe(asked);
        await page
          .getByText("Signed in as Ada Lovelace", { exact: false })
          .waitFor();
        await page.getByRole("button", { name: "Deny" }).click();
        const query = await back.arrived;
        expect(query.get("error")).toBe("access_denied");
        expect(query.get("code")).toBeNull();
        // The question was answered: opened again, it says so.
        await page.waitForURL(/\/callback\?/);
        await page.goto(`${platform.url}${asked}`);
        await page
          .getByRole("heading", { name: "This request has ended" })
          .waitFor();
      },
    );
  },
);
