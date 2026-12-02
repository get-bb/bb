/**
 * The shell in a real browser against a real platform: the owner signs up and makes a link, a
 * second person joins with it in a second browser context, both are listed, the owner removes
 * the second person, and the second context is refused.
 */
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Running, startPlatform } from "./platform.ts";

let platform: Running;
let browser: Browser;

beforeAll(async () => {
  platform = await startPlatform();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await platform?.stop();
});

const fillAndSubmit = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
};

const memberNames = (page: Page) => page.locator(".members li").allInnerTexts();

test("sign up, invite, join, remove", async () => {
  const ada = await (await browser.newContext()).newPage();
  await ada.goto(platform.url);
  await ada.getByRole("heading", { name: "Create the owner account" }).waitFor();
  await fillAndSubmit(ada, "Ada", "ada@example.com");
  await ada.getByText("Ada (owner)").waitFor();
  await ada.getByText("Ada's workspace").waitFor();

  await ada.getByRole("button", { name: "Create an invitation link" }).click();
  const link = await ada.getByLabel("Invitation link").inputValue();
  expect(link).toMatch(new RegExp(`^${platform.url}/join/`));

  const bea = await (await browser.newContext()).newPage();
  await bea.goto(link);
  await bea.getByRole("heading", { name: "Join Ada's workspace" }).waitFor();
  await fillAndSubmit(bea, "Bea", "bea@example.com");
  await bea.getByText("Bea (member)").waitFor();
  expect(new URL(bea.url()).pathname).toBe("/");
  await expect.poll(() => memberNames(bea)).toHaveLength(2);
  expect(await bea.getByRole("button", { name: /Remove/ }).count()).toBe(0);

  await ada.reload();
  await expect.poll(() => memberNames(ada)).toHaveLength(2);
  const names = (await memberNames(ada)).join("\n");
  expect(names).toContain("Ada");
  expect(names).toContain("Bea");

  await ada.getByRole("button", { name: "Remove Bea" }).click();
  await expect.poll(() => memberNames(ada)).toHaveLength(1);

  // Bea's very next request is refused, and her shell goes back to sign-in.
  expect(await bea.evaluate(() => fetch("/shell/me").then((response) => response.status))).toBe(
    401,
  );
  await bea.reload();
  await bea.getByRole("heading", { name: "Sign in" }).waitFor();
});
