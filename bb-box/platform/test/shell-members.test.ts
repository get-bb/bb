/**
 * The shell's Settings follow the members: `/shell/members` with `after` and `wait` answers once
 * the list is another (someone joined, someone was removed), a wait does not hold the
 * platform's stop, and the page shows who joined, and that the link it shows was used, without
 * a reload.
 */
import { connect } from "node:net";
import { type Page } from "playwright-core";
import { afterAll, expect, test } from "vitest";
import { engines, launch } from "./browsers.ts";
import { cleanUp, Person, startPlatform } from "./platform.ts";

afterAll(cleanUp);

const owner = async () => {
  const platform = await startPlatform();
  const ada = new Person(platform.url);
  const signUp = await ada.signUp("Ada", "ada@example.com", {
    setup: platform.setupToken!,
  });
  expect(signUp.status).toBe(200);
  return { platform, ada };
};

const names = (body: { members: Array<{ name: string }> }) =>
  body.members.map((member) => member.name);

test("a wait for the members answers when someone joins, and when someone is removed", async () => {
  const { platform, ada } = await owner();
  const first = await ada.call("GET", "/shell/members");
  expect(names(first.body)).toEqual(["Ada"]);
  expect(typeof first.body.version).toBe("string");

  const invitation = (await ada.call("POST", "/shell/invitations")).body
    .token as string;
  const joined = ada.call(
    "GET",
    `/shell/members?after=${first.body.version}&wait=25`,
  );
  const bea = new Person(platform.url);
  expect(
    (await bea.signUp("Bea", "bea@example.com", { invitation })).status,
  ).toBe(200);
  const afterJoin = await joined;
  expect(afterJoin.status).toBe(200);
  expect(names(afterJoin.body)).toEqual(["Ada", "Bea"]);
  expect(afterJoin.body.version).not.toBe(first.body.version);

  // Both wait; Ada's is told Bea left, and Bea's that she is no longer in the workspace.
  const version = afterJoin.body.version as string;
  const adaWaits = ada.call("GET", `/shell/members?after=${version}&wait=25`);
  const beaWaits = bea.call("GET", `/shell/members?after=${version}&wait=25`);
  const beaId = afterJoin.body.members.find(
    (member: { name: string }) => member.name === "Bea",
  ).id as string;
  expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
    200,
  );
  const afterRemoval = await adaWaits;
  expect(names(afterRemoval.body)).toEqual(["Ada"]);
  expect(afterRemoval.body.version).not.toBe(version);
  expect((await beaWaits).status).toBe(401);

  // A version that is not the list's now is answered at once.
  const stale = await ada.call(
    "GET",
    `/shell/members?after=${version}&wait=25`,
  );
  expect(names(stale.body)).toEqual(["Ada"]);
});

test("a wait for the members does not hold the platform's stop", async () => {
  const { platform, ada } = await owner();
  const { version } = (await ada.call("GET", "/shell/members")).body;
  const socket = connect(platform.port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((resolve) => socket.once("connect", resolve));
  let got = "";
  socket.on("data", (chunk) => (got += chunk.toString("latin1")));
  const closed = new Promise((resolve) => socket.once("close", resolve));
  socket.write(
    `GET /shell/members?after=${version}&wait=25 HTTP/1.1\r\nHost: 127.0.0.1:${platform.port}\r\n` +
      `Cookie: ${ada.cookieHeader()}\r\n\r\n`,
  );
  // Another request answered after that one was sent: by then the wait has been taken.
  expect((await ada.call("GET", "/shell/me")).status).toBe(200);
  const started = Date.now();
  // Held, the stop would wait for the server's 20 s drain.
  await platform.stop("SIGTERM");
  expect(Date.now() - started).toBeLessThan(10_000);
  await closed;
  // Taken before the stop and ended by it, with the list: one taken after would be a 503.
  expect(got).toMatch(/^HTTP\/1\.1 200 /);
  expect(got).toContain('"name":"Ada"');
});

test.runIf(engines.includes("chromium"))(
  "Settings shows who joined, and that its link was used, without a reload",
  async () => {
    const platform = await startPlatform();
    const browser = await launch("chromium");
    try {
      const signUp = async (page: Page, name: string, email: string) => {
        await page.getByLabel("Name").fill(name);
        await page.getByLabel("Email").fill(email);
        await page.getByLabel("Password").fill("correct horse");
        await page.getByRole("button", { name: "Create account" }).click();
        await page
          .getByRole("button", { name: `${name} (`, exact: false })
          .first()
          .waitFor();
      };
      const ada = await (await browser.newContext()).newPage();
      await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
      await signUp(ada, "Ada", "ada@example.com");
      await ada
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Settings", exact: true })
        .click();
      await ada
        .getByRole("button", { name: "Create an invitation link" })
        .click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      const people = ada
        .getByRole("list")
        .filter({ hasText: "ada@example.com" });
      await people.getByText("Ada", { exact: true }).waitFor();

      const bea = await (await browser.newContext()).newPage();
      await bea.goto(link);
      await signUp(bea, "Bea", "bea@example.com");

      await people.getByText("bea@example.com").waitFor();
      await ada
        .getByText("This link has been used.", { exact: false })
        .waitFor();
      expect(await ada.getByLabel("Invitation link").count()).toBe(0);
    } finally {
      await browser.close();
    }
  },
);

test.runIf(engines.includes("chromium"))(
  "Settings asks about its link again only when the members change, not on each idle answer",
  async () => {
    const platform = await startPlatform();
    const browser = await launch("chromium");
    try {
      const ada = await (await browser.newContext()).newPage();
      // A held read is answered, as an idle one is after 25 s, with the list as it is; three
      // of them once the link is shown, then the platform's own waits.
      let shown!: () => void;
      const linkShown = new Promise<void>((resolve) => (shown = resolve));
      let idle = 0;
      await ada.route(/\/shell\/members\?after=/, async (route) => {
        await linkShown;
        if (idle === 3) return route.continue();
        const response = await route.fetch({
          url: `${platform.url}/shell/members`,
        });
        idle++;
        await route.fulfill({ response });
      });
      const checks: string[] = [];
      ada.on("request", (request) => {
        if (request.url().includes("/shell/sign-up?invitation="))
          checks.push(request.url());
      });

      await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada.getByLabel("Name").fill("Ada");
      await ada.getByLabel("Email").fill("ada@example.com");
      await ada.getByLabel("Password").fill("correct horse");
      await ada.getByRole("button", { name: "Create account" }).click();
      await ada
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Settings", exact: true })
        .click();
      await ada
        .getByRole("button", { name: "Create an invitation link" })
        .click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      shown();
      await expect.poll(() => idle, { timeout: 10_000 }).toBe(3);

      // Bea joins: one more check, which finds the link used. Every answer before hers has
      // been drawn by then.
      const bea = await (await browser.newContext()).newPage();
      await bea.goto(link);
      await bea.getByLabel("Name").fill("Bea");
      await bea.getByLabel("Email").fill("bea@example.com");
      await bea.getByLabel("Password").fill("correct horse");
      await bea.getByRole("button", { name: "Create account" }).click();
      await ada
        .getByText("This link has been used.", { exact: false })
        .waitFor();
      // One when the link was made, one when Bea joined.
      expect(checks).toHaveLength(2);
    } finally {
      await browser.close();
    }
  },
);
