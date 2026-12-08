/**
 * Tokens in Settings (docs/protocol/2-calls.md, "A person's own token"), in Chromium: a person
 * makes a token, sees it once, copies it, uses it, sees that it was used, ends it, and it stops
 * working. The owner sees every member's; a member sees only their own.
 */
import { type Browser, chromium } from "playwright-core";
import { afterAll, describe, expect, test } from "vitest";
import { engines } from "./engines.ts";
import { appsDir, cleanUp, fixture, type Person, withTwo } from "./platform.ts";

afterAll(cleanUp);

describe.runIf(engines.includes("chromium"))("Tokens in Settings", () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await browser?.close();
  });

  const pageOf = async (person: Person, url: string) => {
    browser ??= await chromium.launch();
    const context = await browser.newContext({
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await context.addCookies(
      [...person.cookies].map(([name, value]) => ({ name, value, url })),
    );
    return context.newPage();
  };

  test("a person makes a token, sees it once, copies it, uses it, sees it used, ends it, and it stops working; a member sees only their own", async () => {
    const { platform, ada, bea, workspace } = await withTwo({
      apps: appsDir(fixture("apps", "minter")),
    });
    const beas = (
      await bea.call("POST", "/shell/tokens", { name: "Bea's script" })
    ).body;
    const page = await pageOf(ada, platform.url);
    await page.goto(`${platform.url}/settings/tokens`);
    const tokens = page.getByRole("region", { name: "Tokens" });
    // The owner sees Bea's, with whose it is.
    await tokens
      .locator(`[data-token-row="${beas.id}"]`)
      .getByText("Bea", { exact: true })
      .waitFor();

    // New token: a name and a life.
    await tokens.getByRole("button", { name: "New token" }).click();
    const dialog = page.locator("[data-new-token]");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Laptop");
    await dialog.getByRole("combobox", { name: "Lasts" }).click();
    await page.getByRole("option", { name: "30 days" }).click();
    await dialog.getByRole("button", { name: "Make token" }).click();

    // Shown once, with a sentence that says so, and copied.
    await dialog
      .getByText("Copy it now: it will not be shown again.")
      .waitFor();
    const shown = await dialog
      .getByRole("textbox", { name: "Token", exact: true })
      .inputValue();
    expect(shown).toMatch(/^bbx_[A-Za-z0-9]{40}$/);
    await dialog.getByRole("button", { name: "Copy" }).first().click();
    // Its words say so; its name for a reader stays Copy.
    await dialog.getByText("Copied", { exact: true }).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      shown,
    );
    // The ways to use it, on this box's own address.
    expect(
      await dialog.getByRole("textbox", { name: "List the APIs" }).inputValue(),
    ).toBe(
      `curl -sS -H "Authorization: Bearer ${shown}" "${platform.url}/api/w/${workspace}/apis"`,
    );
    expect(
      await dialog.getByRole("textbox", { name: "Push with git" }).inputValue(),
    ).toBe(
      `git -c http.extraHeader="Authorization: Bearer ${shown}" push "${platform.url}/git/my-app.git" HEAD:main`,
    );
    expect(
      await dialog.getByRole("textbox", { name: "MCP address" }).inputValue(),
    ).toBe(`${platform.url}/mcp`);
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached" });
    // Gone from the page once closed: nowhere in it, nor in what the list says.
    expect(await page.content()).not.toContain(shown);

    const made = (await ada.call("GET", "/shell/tokens")).body.tokens.find(
      (token: { name: string }) => token.name === "Laptop",
    );
    expect(made.expiresAt - made.madeAt).toBe(30 * 24 * 60 * 60 * 1000);
    const row = tokens.locator(`[data-token-row="${made.id}"]`);
    await row.getByText("never used", { exact: false }).waitFor();

    // Used, from outside: the row says so when the tab is shown again.
    const apis = () =>
      fetch(`${platform.url}/api/w/${workspace}/apis`, {
        headers: { authorization: `Bearer ${shown}` },
      });
    expect((await apis()).status).toBe(200);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await row.getByText("last used today", { exact: false }).waitFor();

    // Ended, after a question that says what stops working.
    await row.getByRole("button", { name: "End Laptop" }).click();
    const question = page.getByRole("alertdialog");
    await question
      .getByText("stops working at once", { exact: false })
      .waitFor();
    await question.getByRole("button", { name: "End token" }).click();
    await question.waitFor({ state: "detached" });
    await row.waitFor({ state: "detached" });
    const after = await apis();
    expect(after.status).toBe(401);
    expect((await after.json()).error.message).toBe(
      "This token has ended: it was ended in Settings, its time is up, or the person it was for is no longer in the workspace.",
    );

    // A member sees her own, and no one else's.
    await ada.call("POST", "/shell/tokens", { name: "Ada's other" });
    const member = await pageOf(bea, platform.url);
    await member.goto(`${platform.url}/settings/tokens`);
    const hers = member.getByRole("region", { name: "Tokens" });
    await hers.locator(`[data-token-row="${beas.id}"]`).waitFor();
    expect(await hers.locator("[data-token-row]").count()).toBe(1);
    expect(await hers.getByText("Ada's other").count()).toBe(0);
    await hers.getByRole("region", { name: "Your tokens" }).waitFor();
  });
});
