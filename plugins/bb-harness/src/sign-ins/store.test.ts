import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { open, seal } from "./seal.js";
import {
  createSignInStore,
  SIGN_INS_FILE_NAME,
  SIGN_INS_KEY_FILE_NAME,
} from "./store.js";

describe("the store of sign-ins", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-sign-ins-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function oauth(access: string, expires: number): OAuthCredential {
    return { type: "oauth", access, refresh: `refresh-of-${access}`, expires };
  }

  it("keeps a credential sealed in a file only its owner can read, and opens it again in another process's store", async () => {
    const store = createSignInStore({ directory, now: () => 1_000 });
    await store.put("anthropic", { type: "api_key", key: "sk-secret-1" });
    await store.put("openai", oauth("token-secret-2", 9_000));

    const text = readFileSync(join(directory, SIGN_INS_FILE_NAME), "utf8");
    expect(text).not.toContain("sk-secret-1");
    expect(text).not.toContain("token-secret-2");
    expect(text).not.toContain("refresh-of");
    if (process.platform !== "win32") {
      for (const name of [SIGN_INS_FILE_NAME, SIGN_INS_KEY_FILE_NAME]) {
        expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
      }
    }
    expect(store.records()).toEqual({
      anthropic: { type: "api_key", at: 1_000 },
      openai: { type: "oauth", at: 1_000, expires: 9_000 },
    });
    expect(await store.list()).toEqual([
      { providerId: "anthropic", type: "api_key" },
      { providerId: "openai", type: "oauth" },
    ]);

    const reopened = createSignInStore({ directory });
    expect(await reopened.read("anthropic")).toEqual({
      type: "api_key",
      key: "sk-secret-1",
    });
    expect(await reopened.read("openai")).toMatchObject({
      access: "token-secret-2",
    });
    expect(await reopened.read("nobody")).toBeUndefined();
  });

  it("does not open what was sealed for one provider under another's name, or with another key", () => {
    const key = Buffer.alloc(32, 7);
    const sealed = seal(key, "anthropic", { key: "sk" });
    expect(open(key, "anthropic", sealed)).toEqual({ key: "sk" });
    expect(() => open(key, "openai", sealed)).toThrow();
    expect(() => open(Buffer.alloc(32, 8), "anthropic", sealed)).toThrow();
    expect(seal(key, "anthropic", { key: "sk" })).not.toBe(sealed);
  });

  it("runs one change to a provider's credential at a time, so two exchanges at once make one", async () => {
    const store = createSignInStore({ directory });
    await store.put("openai", oauth("old", 0));
    let exchanges = 0;
    const exchange = () =>
      store.modify("openai", async (current) => {
        if (current?.type !== "oauth" || current.expires > 0) {
          return undefined;
        }
        exchanges += 1;
        await new Promise((done) => setTimeout(done, 30));
        return oauth(`new-${exchanges}`, 5_000);
      });
    const [first, second] = await Promise.all([exchange(), exchange()]);
    expect(exchanges).toBe(1);
    expect(first).toMatchObject({ access: "new-1" });
    expect(second).toMatchObject({ access: "new-1" });
    expect(await createSignInStore({ directory }).read("openai")).toMatchObject(
      { access: "new-1", refresh: "refresh-of-new-1" },
    );
  });

  it("keeps the old credential when a change fails, and removes it at sign-out", async () => {
    const store = createSignInStore({ directory });
    const changes: number[] = [];
    store.onChange(() => changes.push(changes.length));
    await store.put("openai", oauth("kept", 0));
    await expect(
      store.modify("openai", async () => {
        throw new Error("the provider said no");
      }),
    ).rejects.toThrow("the provider said no");
    expect(await store.read("openai")).toMatchObject({ access: "kept" });

    await store.delete("openai");
    expect(await store.read("openai")).toBeUndefined();
    expect(store.records()).toEqual({});
    expect(
      readFileSync(join(directory, SIGN_INS_FILE_NAME), "utf8"),
    ).not.toContain("openai");
    expect(changes).toHaveLength(2);
  });

  it("counts a sign-in whose key is gone as signed out, and says so once asked", async () => {
    const said: string[] = [];
    const store = createSignInStore({ directory });
    await store.put("anthropic", { type: "api_key", key: "sk-lost" });
    rmSync(join(directory, SIGN_INS_KEY_FILE_NAME));
    const later = createSignInStore({
      directory,
      log: (message) => said.push(message),
    });
    expect(await later.read("anthropic")).toBeUndefined();
    expect(said[0]).toContain("could not be opened");
    expect(said.join(" ")).not.toContain("sk-lost");
  });

  it("gives the same device id every time", () => {
    const first = createSignInStore({ directory }).deviceId();
    expect(first).toMatch(/^[0-9a-f-]{36}$/u);
    expect(createSignInStore({ directory }).deviceId()).toBe(first);
  });
  it("keeps more than one account of a provider, in the order they were added, with the one new threads use", async () => {
    let clock = 1_000;
    const store = createSignInStore({ directory, now: () => clock });
    expect(store.newAccountId("anthropic")).toBe("anthropic");
    expect(store.defaultAccount("anthropic")).toBeUndefined();
    await store.put("anthropic", { type: "api_key", key: "sk-first" });
    const second = store.newAccountId("anthropic");
    expect(second).toMatch(/^anthropic#[0-9a-f]{8}$/u);
    clock = 2_000;
    await store.put(second, oauth("token-second", 9_000), "Work");
    clock = 3_000;
    await store.put(
      "anthropic",
      { type: "api_key", key: "sk-first-again" },
      "ignored",
    );
    await store.put("openai", { type: "api_key", key: "sk-other" });

    expect(store.accounts("anthropic")).toEqual([
      {
        id: "anthropic",
        provider: "anthropic",
        label: "ignored",
        type: "api_key",
        at: 3_000,
      },
      {
        id: second,
        provider: "anthropic",
        label: "Work",
        type: "oauth",
        at: 2_000,
        expires: 9_000,
      },
    ]);
    expect(store.defaultAccount("anthropic")).toBe("anthropic");
    await store.setDefault(second);
    expect(store.defaultAccount("anthropic")).toBe(second);
    await store.rename(second, "  Personal ");
    await store.rename("anthropic", "");
    const later = createSignInStore({ directory });
    expect(
      later.accounts("anthropic").map((account) => [account.id, account.label]),
    ).toEqual([
      ["anthropic", undefined],
      [second, "Personal"],
    ]);
    expect(later.defaultAccount("anthropic")).toBe(second);
    expect(await later.read(second)).toEqual(oauth("token-second", 9_000));

    await later.delete(second);
    expect(later.defaultAccount("anthropic")).toBe("anthropic");
    await later.delete("anthropic");
    expect(later.accounts("anthropic")).toEqual([]);
    expect(later.newAccountId("anthropic")).toBe("anthropic");
    await expect(later.setDefault(second)).rejects.toThrow(/no account/u);
  });

  it("remembers that an account's sign-in ran out until it is signed in to again", async () => {
    const store = createSignInStore({ directory, now: () => 1_000 });
    await store.put("anthropic", oauth("token-first", 9_000));
    await store.markRanOut("anthropic");
    await store.markRanOut("anthropic#missing");
    expect(createSignInStore({ directory }).accounts("anthropic")).toEqual([
      expect.objectContaining({ id: "anthropic", ranOut: true }),
    ]);
    await store.put("anthropic", oauth("token-again", 19_000));
    expect(store.accounts("anthropic")[0]).not.toHaveProperty("ranOut");
  });
});
