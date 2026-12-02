import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backfillGithubPictures, githubPicture } from "../src/app/pictures.ts";
import { getAuth } from "../src/auth.ts";
import { createNodeDeployment, type NodeDeployment } from "../src/platform.node.ts";

const ORIGIN = "http://docode.test";

let deployment: NodeDeployment;

beforeAll(() => {
  const dataDir = mkdtempSync(join(tmpdir(), "docode-pictures-"));
  deployment = createNodeDeployment({
    dataDir,
    env: { DOCODE_BASE_URL: ORIGIN, DOCODE_DATA_DIR: dataDir, DOCODE_SIGNUP: "open" },
    plugins: [],
    onReport: (error) => console.error("[pictures test]", error),
  });
});
afterAll(async () => {
  await deployment.close();
});

const call = (method: string, path: string, cookie: string, body?: unknown) =>
  deployment.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

/** A new person, signed in: their cookie and id. */
async function person(email: string): Promise<{ cookie: string; id: string }> {
  const account = { name: "Ada Lovelace", email, password: "a long password" };
  await call("POST", "/api/account/sign-up/email", "", account);
  const signedIn = await call("POST", "/api/account/sign-in/email", "", account);
  const cookie = signedIn.headers
    .getSetCookie()
    .map((one) => one.split(";")[0])
    .join("; ");
  const me = (await (await call("GET", "/api/v1/users/me", cookie)).json()) as { id: string };
  return { cookie, id: me.id };
}

const me = async (cookie: string) =>
  (await (await call("GET", "/api/v1/users/me", cookie)).json()) as {
    image: string | null;
    githubImage: string | null;
  };

/** Link a GitHub account to a person as Better Auth's link does, hooks and all. */
async function linkGithub(userId: string, githubId: string) {
  const context = await (await getAuth(deployment.platform)).$context;
  return context.internalAdapter.createAccount({
    userId,
    providerId: "github",
    accountId: githubId,
    accessToken: "token",
  });
}

// The smallest WebP there is: RIFF, a length, WEBP, and a VP8L chunk of one pixel.
const WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
  0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe,
  0x07, 0x00,
]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

describe("a person's picture", () => {
  it("is their GitHub account's once one is linked, and goes when it is unlinked", async () => {
    const { cookie, id } = await person("linked@example.com");
    expect(await me(cookie)).toMatchObject({ image: null, githubImage: null });

    const account = await linkGithub(id, "4242");
    expect(await me(cookie)).toMatchObject({
      image: githubPicture("4242"),
      githubImage: githubPicture("4242"),
    });

    const context = await (await getAuth(deployment.platform)).$context;
    await context.internalAdapter.deleteAccount(account.id);
    expect(await me(cookie)).toMatchObject({ image: null, githubImage: null });
  });

  it("can be one of their own, which a later GitHub sign-in leaves alone, and is served", async () => {
    const { cookie, id } = await person("own@example.com");
    const account = await linkGithub(id, "777");

    const set = await call("PUT", "/api/v1/users/me/picture", cookie, {
      picture: "own",
      mimeType: "image/webp",
      data: base64(WEBP),
    });
    expect(set.status).toBe(200);
    const after = (await set.json()) as { image: string; githubImage: string };
    expect(after.image).toMatch(new RegExp(`^/api/v1/users/${id}/picture\\?v=\\d+$`));
    expect(after.githubImage).toBe(githubPicture("777"));

    // Signing in with GitHub again updates the account: the picture stays theirs.
    const context = await (await getAuth(deployment.platform)).$context;
    await context.internalAdapter.updateAccount(account.id, { accessToken: "newer" });
    expect((await me(cookie)).image).toBe(after.image);

    // Anyone signed in sees it; nobody else.
    const other = await person("other@example.com");
    const served = await call("GET", after.image, other.cookie);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(WEBP);
    expect((await deployment.fetch(new Request(`${ORIGIN}${after.image}`))).status).toBe(401);

    // Back to GitHub's, then none, which a GitHub sign-in also leaves alone.
    const github = await call("PUT", "/api/v1/users/me/picture", cookie, { picture: "github" });
    expect(((await github.json()) as { image: string }).image).toBe(githubPicture("777"));
    expect((await call("GET", after.image, other.cookie)).status).toBe(404);
    await call("PUT", "/api/v1/users/me/picture", cookie, { picture: "none" });
    await context.internalAdapter.updateAccount(account.id, { accessToken: "newest" });
    expect((await me(cookie)).image).toBeNull();
  });

  it("must be the image it says it is, and small", async () => {
    const { cookie } = await person("wrong@example.com");
    const png = await call("PUT", "/api/v1/users/me/picture", cookie, {
      picture: "own",
      mimeType: "image/png",
      data: base64(WEBP),
    });
    expect(png.status).toBe(400);
    const large = new Uint8Array(300 * 1024);
    large.set(WEBP);
    const big = await call("PUT", "/api/v1/users/me/picture", cookie, {
      picture: "own",
      mimeType: "image/webp",
      data: base64(large).slice(0, 359_000),
    });
    expect(big.status).toBe(400);
    expect((await me(cookie)).image).toBeNull();
  });

  it("is given to people who linked GitHub before a link brought its picture", async () => {
    const { cookie, id } = await person("before@example.com");
    await linkGithub(id, "9001");
    const { db } = deployment.platform;
    await db.run("UPDATE user SET image = NULL WHERE id = ?", id);
    const chose = await person("chose@example.com");
    await linkGithub(chose.id, "9002");
    await call("PUT", "/api/v1/users/me/picture", chose.cookie, { picture: "none" });

    await backfillGithubPictures(db);
    expect((await me(cookie)).image).toBe(githubPicture("9001"));
    expect((await me(chose.cookie)).image).toBeNull();
  });
});
