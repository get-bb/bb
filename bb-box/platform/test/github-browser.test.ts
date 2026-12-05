/**
 * Signing in with GitHub in Chromium, the whole trip: the owner by the setup link, a member by an
 * invitation, a stranger refused on the card, and a member who connects GitHub in Settings and
 * disconnects it. GitHub is the stand-in (github.ts): the browser's requests to github.com are
 * sent there, and its Authorize link is pressed.
 */
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { refusals } from "../src/refusals.ts";
import { engines } from "./engines.ts";
import { type StandIn, standInGitHub } from "./github.ts";
import { cleanUp, Person, startPlatform } from "./platform.ts";

let github: StandIn;
beforeAll(async () => {
  github = await standInGitHub();
});
afterAll(async () => {
  await cleanUp();
  await github?.close();
});

describe.runIf(engines.includes("chromium"))("Sign in with GitHub", () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await browser?.close();
  });

  /** A browser of its own, whose github.com is the stand-in. */
  const context = async () => {
    browser ??= await chromium.launch();
    const made = await browser.newContext();
    await made.route("https://github.com/**", (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        status: 302,
        headers: {
          location: `${github.url}/github.com${url.pathname}${url.search}`,
        },
      });
    });
    return made;
  };

  /** Presses "Continue with GitHub" (or another button), then Authorize on GitHub's page. */
  const throughGitHub = async (
    page: Page,
    login: string,
    button = "Continue with GitHub",
  ) => {
    github.as(login);
    await page.getByRole("button", { name: button }).click();
    await page.getByRole("heading", { name: "Authorize bb box" }).waitFor();
    expect(
      page.url().startsWith(`${github.url}/github.com/login/oauth/authorize?`),
    ).toBe(true);
    await page.getByRole("link", { name: "Authorize" }).click();
  };

  test("the owner by the setup link and a member by an invitation, each through GitHub; a stranger is told why not; a password member connects GitHub and disconnects it", async () => {
    const platform = await startPlatform({ github });
    github.add({
      id: 9001,
      login: "octo-ada",
      name: "Ada Lovelace",
      emails: [{ email: "ada@users.example", primary: true, verified: true }],
    });
    github.add({
      id: 9002,
      login: "bea-gh",
      name: "Bea Bird",
      emails: [{ email: "bea@users.example", primary: true, verified: true }],
    });
    github.add({
      id: 9003,
      login: "stranger",
      emails: [{ email: "who@users.example", primary: true, verified: true }],
    });
    github.add({
      id: 9004,
      login: "cleo-gh",
      emails: [{ email: "cleo@users.example", primary: true, verified: true }],
    });

    // The owner: the setup link, then GitHub.
    const adaContext = await context();
    const ada = await adaContext.newPage();
    await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
    await ada.getByRole("heading", { name: "Set up this workspace" }).waitFor();
    await throughGitHub(ada, "octo-ada");
    // In, on Settings (no apps here), signed in as the owner by GitHub alone.
    await ada.goto(`${platform.url}/settings/sign-in`);
    const signIn = ada.getByRole("region", { name: "Sign-in" });
    await signIn
      .getByText(
        "Connected as @octo-ada. It is your only way in, so it stays connected.",
      )
      .waitFor();
    await signIn.getByText("None: you sign in with GitHub.").waitFor();
    expect(
      await signIn.getByRole("button", { name: "Disconnect" }).isDisabled(),
    ).toBe(true);
    expect(new URL(ada.url()).pathname).toBe("/settings/sign-in");
    await ada.goto(`${platform.url}/settings/members`);
    const members = ada.getByRole("region", { name: "People" });
    await members.getByText("Ada Lovelace", { exact: true }).waitFor();

    // An invitation, made on the page, used through GitHub.
    await ada
      .getByRole("button", { name: "Create an invitation link" })
      .click();
    const link = await ada.getByLabel("Invitation link").inputValue();
    const beaContext = await context();
    const bea = await beaContext.newPage();
    await bea.goto(link);
    await bea
      .getByRole("heading", { name: "Join Ada Lovelace's workspace" })
      .waitFor();
    await throughGitHub(bea, "bea-gh");
    await bea.goto(`${platform.url}/settings/sign-in`);
    await bea
      .getByRole("region", { name: "Sign-in" })
      .getByText("Connected as @bea-gh.", { exact: false })
      .waitFor();
    // Ada's page sees her join, and that the link was used.
    await members.getByText("Bea Bird", { exact: true }).waitFor();
    await ada.getByText("This link has been used.", { exact: false }).waitFor();

    // A stranger: back on the card, with the sentence a sign-up without an invitation gets.
    const strangerContext = await context();
    const stranger = await strangerContext.newPage();
    await stranger.goto(platform.url);
    await stranger.getByRole("heading", { name: "Sign in" }).waitFor();
    await throughGitHub(stranger, "stranger");
    await stranger.getByText(refusals.needs_invitation).waitFor();
    await stranger.getByRole("heading", { name: "Sign in" }).waitFor();
    expect(new URL(stranger.url()).search).toBe("");

    // A member with a password connects GitHub in Settings, and disconnects it.
    await ada
      .getByRole("button", { name: "Create an invitation link" })
      .click();
    const second = await ada.getByLabel("Invitation link").inputValue();
    const cleoPerson = new Person(platform.url);
    expect(
      (
        await cleoPerson.signUp("Cleo", "cleo@example.com", {
          invitation: second.split("/join/")[1]!,
        })
      ).status,
    ).toBe(200);
    const cleoContext = await context();
    await cleoContext.addCookies(
      [...cleoPerson.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const cleo = await cleoContext.newPage();
    await cleo.goto(`${platform.url}/settings/sign-in`);
    const cleoSignIn = cleo.getByRole("region", { name: "Sign-in" });
    await cleoSignIn.getByText("Not connected.").waitFor();
    await throughGitHub(cleo, "cleo-gh", "Connect GitHub");
    await cleoSignIn.getByText("Connected as @cleo-gh.").waitFor();
    expect(new URL(cleo.url()).pathname).toBe("/settings/sign-in");

    await cleoSignIn.getByRole("button", { name: "Disconnect" }).click();
    const question = cleo.getByRole("alertdialog");
    await question.getByRole("button", { name: "Disconnect" }).click();
    await question.waitFor({ state: "detached" });
    await cleoSignIn.getByText("Not connected.").waitFor();
    // Bea's GitHub cannot be connected to Cleo's account too: said in Settings.
    await throughGitHub(cleo, "bea-gh", "Connect GitHub");
    await cleoSignIn.getByText(refusals.github_taken).waitFor();
    await cleoSignIn.getByText("Not connected.").waitFor();
    expect(new URL(cleo.url()).search).toBe("");
  });
});
