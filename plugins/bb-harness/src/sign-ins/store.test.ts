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
});
