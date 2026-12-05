/**
 * Pictures of signing in with GitHub, for a person to look at: not a test. It starts the
 * platform from source with the GitHub stand-in (github.ts), and writes PNG files into the folder
 * given, in Chromium, in light and dark and at a phone's width: the card with "Continue with
 * GitHub" (setup, sign-in, an invitation, a refusal), and the Sign-in section of Settings (GitHub
 * the only way in; a password and no GitHub; both; a refusal; the question before disconnecting).
 *
 *   BB_BOX_TEST_PORT=21100 node test/github-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell.
 */
import { mkdirSync } from "node:fs";
import type { BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import { standInGitHub } from "./github.ts";
import { cleanUp, Person, startPlatform } from "./platform.ts";

const out = process.argv[2] ?? "/tmp/github-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const variants = [
  ["light", wide],
  ["dark", { ...wide, colorScheme: "dark" as const }],
  ["phone", phone],
] as const;

const github = await standInGitHub();
const platform = await startPlatform({ github });
const browser = await launch("chromium");

/** Through GitHub as `login`, without a browser: where the platform sends the person on to. */
const trip = async (
  person: Person,
  login: string,
  kind: "sign-in" | "link",
  link: Record<string, string> = {},
) => {
  github.as(login);
  const { body } = await person.call(
    "POST",
    `/shell/auth/${kind}/github`,
    undefined,
    link,
  );
  const response = await fetch(github.approve(body.url), {
    redirect: "manual",
    headers: { cookie: person.cookieHeader() },
  });
  person.keep(response);
};

const open = async (
  options: BrowserContextOptions,
  person: Person | undefined,
  path: string,
) => {
  const context = await browser.newContext(options);
  if (person !== undefined)
    await context.addCookies(
      [...person.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
  const page = await context.newPage();
  await page.goto(`${platform.url}${path}`);
  return page;
};
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/github-${name}.png` });
};
const toSignIn = async (page: Page) => {
  await page
    .getByRole("heading", { name: "Sign-in", exact: true, level: 2 })
    .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
};

try {
  for (const user of [
    { id: 1, login: "ada", name: "Ada Lovelace" },
    { id: 2, login: "bea-bird", name: "Bea Bird" },
    { id: 3, login: "cleo", name: "Cleo" },
  ])
    github.add({
      ...user,
      emails: [
        { email: `${user.login}@users.example`, primary: true, verified: true },
      ],
    });

  // The card, before there is an owner: the setup link.
  for (const [name, options] of variants) {
    const page = await open(
      options,
      undefined,
      `/setup/${platform.setupToken}`,
    );
    await page.getByRole("button", { name: "Continue with GitHub" }).waitFor();
    await shot(page, `card-setup-${name}`);
    await page.context().close();
  }

  // Ada becomes the owner through GitHub; Bea joins with a password, Cleo too and connects
  // GitHub.
  const ada = new Person(platform.url);
  await trip(ada, "ada", "sign-in", { "bb-setup": platform.setupToken! });
  const invite = async () =>
    (await ada.call("POST", "/shell/invitations")).body.token as string;
  const bea = new Person(platform.url);
  await bea.signUp("Bea Bird", "bea@example.com", {
    invitation: await invite(),
  });
  const cleo = new Person(platform.url);
  await cleo.signUp("Cleo", "cleo@example.com", { invitation: await invite() });
  await trip(cleo, "cleo", "link");
  const join = await invite();

  for (const [name, options] of variants) {
    let page = await open(options, undefined, "/");
    await page.getByRole("button", { name: "Continue with GitHub" }).waitFor();
    await shot(page, `card-sign-in-${name}`);
    await page.context().close();

    page = await open(options, undefined, `/join/${join}`);
    await page.getByRole("button", { name: "Continue with GitHub" }).waitFor();
    await shot(page, `card-join-${name}`);
    await page.context().close();

    page = await open(options, undefined, "/?github=needs_invitation");
    await page.getByRole("alert").waitFor();
    await shot(page, `card-refused-${name}`);
    await page.context().close();

    page = await open(options, ada, "/settings/sign-in");
    await page.getByText("Connected as @ada.", { exact: false }).waitFor();
    await toSignIn(page);
    await shot(page, `settings-github-only-${name}`);
    await page.context().close();

    page = await open(options, bea, "/settings/sign-in");
    await page.getByText("Not connected.").waitFor();
    await toSignIn(page);
    await shot(page, `settings-password-${name}`);
    await page.context().close();

    page = await open(options, bea, "/settings/sign-in?github=github_taken");
    await page.getByText("Not connected.").waitFor();
    await toSignIn(page);
    await shot(page, `settings-refused-${name}`);
    await page.context().close();

    page = await open(options, cleo, "/settings/sign-in");
    await page.getByText("Connected as @cleo.").waitFor();
    await toSignIn(page);
    await shot(page, `settings-both-${name}`);
    await page
      .getByRole("region", { name: "Sign-in" })
      .getByRole("button", { name: "Disconnect" })
      .click();
    await page.getByRole("alertdialog").waitFor();
    await shot(page, `settings-disconnect-${name}`);
    await page.context().close();
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await cleanUp();
  await github.close();
}
