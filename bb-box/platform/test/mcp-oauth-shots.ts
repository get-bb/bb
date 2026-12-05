/**
 * Pictures of sign-in for MCP clients, for a person to look at: not a test. It starts the
 * platform from source with a stand-in for clients' documents, has clients ask as Claude Code (a
 * program on this computer, registered), Claude (known by its document, back to its site) and
 * Cursor (an app's scheme) would, and writes PNG files into the folder given, in Chromium, in light
 * and dark and at a phone's width: the question to each, the same question signed out, a client
 * refused on the page, the page once answered, Settings' MCP clients, and the question before
 * ending one.
 *
 *   BB_BOX_TEST_PORT=21100 node test/mcp-oauth-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell.
 */
import { mkdirSync } from "node:fs";
import type { BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import {
  authorize,
  authorizeUrl,
  connect,
  mcp,
  register,
  standInDocuments,
} from "./oauth.ts";
import { appsDir, cleanUp, Person, startPlatform } from "./platform.ts";

const out = process.argv[2] ?? "/tmp/mcpauth-shots";
const prefix = "mcpauth";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const looks = [
  ["light", wide],
  ["dark", { ...wide, colorScheme: "dark" as const }],
  ["phone", phone],
  ["phone-dark", { ...phone, colorScheme: "dark" as const }],
] as const;

const documents = await standInDocuments();
const claude = "https://claude.ai/oauth/mcp-client-metadata";
documents.publish(claude, {
  client_id: claude,
  client_name: "Claude",
  client_uri: "https://claude.ai",
  redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
});
const platform = await startPlatform({
  apps: appsDir(),
  clientMetadata: documents.url,
});
const browser = await launch("chromium");
try {
  const ada = new Person(platform.url);
  await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const bea = new Person(platform.url);
  await bea.signUp("Bea Bird", "bea@example.com", {
    invitation: invitation.token,
  });

  const claudeCode = await register(
    platform,
    ["http://localhost/callback"],
    "Claude Code",
  );
  const cursor = await register(
    platform,
    ["cursor://anysphere.cursor-mcp/oauth/callback"],
    "Cursor",
  );
  // What Settings lists: Ada's three, one used; Bea's one.
  const used = await connect(platform, ada, {
    clientId: claudeCode,
    redirectUri: "http://localhost:54012/callback",
  });
  await mcp(platform, used.tokens.access_token, "tools/list");
  await connect(platform, ada, {
    clientId: claude,
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
  });
  await connect(platform, ada, {
    clientId: cursor,
    redirectUri: "cursor://anysphere.cursor-mcp/oauth/callback",
  });
  await connect(platform, bea, {
    clientId: await register(platform, ["http://127.0.0.1/callback"], "Codex"),
  });

  const ask = async (clientId: string, redirectUri: string) =>
    authorize(authorizeUrl(platform, clientId, redirectUri).url);
  const questions = {
    loopback: await ask(claudeCode, "http://localhost:54013/callback"),
    site: await ask(claude, "https://claude.ai/api/mcp/auth_callback"),
    app: await ask(cursor, "cursor://anysphere.cursor-mcp/oauth/callback"),
  };
  const refused = await ask(
    claudeCode,
    "https://evil.example/api/mcp/auth_callback",
  );

  const open = async (
    options: BrowserContextOptions,
    person: Person | undefined,
  ) => {
    const context = await browser.newContext(options);
    // Where an answer sends the browser: no content, so that the answered page stays in view.
    for (const at of ["https://claude.ai/**", "http://localhost:54013/**"])
      await context.route(at, (route) => route.fulfill({ status: 204 }));
    if (person !== undefined)
      await context.addCookies(
        [...person.cookies].map(([name, value]) => ({
          name,
          value,
          url: platform.url,
        })),
      );
    return context.newPage();
  };
  const shot = async (page: Page, name: string) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${prefix}-${name}.png` });
  };

  for (const [look, options] of looks) {
    const page = await open(options, ada);
    for (const [kind, location] of Object.entries(questions)) {
      await page.goto(location);
      await page.getByRole("button", { name: "Approve" }).waitFor();
      await shot(page, `ask-${kind}-${look}`);
    }
    await page.goto(refused);
    await page.getByRole("alert").waitFor();
    await shot(page, `refused-${look}`);

    await page.goto(`${platform.url}/settings/mcp-clients`);
    const section = page.getByRole("region", { name: "MCP clients" });
    await section.locator("[data-client-row]").first().waitFor();
    await section.evaluate((element) =>
      element.scrollIntoView({ block: "start" }),
    );
    await shot(page, `settings-${look}`);
    const menu = section.getByRole("button", {
      name: "More actions for Cursor",
    });
    if ((await menu.count()) > 0) {
      await menu.click();
      await page.getByRole("menuitem", { name: "End" }).click();
    } else {
      await section.getByRole("button", { name: "End Cursor" }).click();
    }
    await page.getByRole("alertdialog").waitFor();
    await shot(page, `end-${look}`);
    await page.keyboard.press("Escape");
    await page.context().close();

    const signedOut = await open(options, undefined);
    await signedOut.goto(questions.site);
    await signedOut
      .getByText("An MCP client asks to connect. Sign in to answer it.")
      .waitFor();
    await shot(signedOut, `signed-out-${look}`);
    await signedOut.context().close();
  }

  // Answered, once per look: each is a question of its own.
  for (const [look, options] of looks) {
    const page = await open(options, ada);
    await page.goto(
      await ask(claude, "https://claude.ai/api/mcp/auth_callback"),
    );
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("heading", { name: "Claude is connected" }).waitFor();
    await shot(page, `approved-${look}`);
    await page.goto(
      await ask(claude, "https://claude.ai/api/mcp/auth_callback"),
    );
    await page.getByRole("button", { name: "Deny" }).click();
    await page.getByRole("heading", { name: "Not connected" }).waitFor();
    await shot(page, `denied-${look}`);
    await page.goto(questions.loopback);
    await page.getByRole("button", { name: "Approve" }).click();
    await page
      .getByRole("heading", { name: "Claude Code is connected" })
      .waitFor();
    await page.goto(questions.loopback);
    await page.getByRole("alert").waitFor();
    await shot(page, `ended-${look}`);
    await page.context().close();
    questions.loopback = await ask(
      claudeCode,
      "http://localhost:54013/callback",
    );
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await documents.close();
  await cleanUp();
}
