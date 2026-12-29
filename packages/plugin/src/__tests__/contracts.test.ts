import { fileURLToPath } from "node:url";
import { PLUGIN_API_VERSION } from "@bb/domain";
import { beforeAll, describe, expect, it } from "vitest";

type Files = Readonly<Record<string, string>>;
interface Contracts {
  currentDeclarations(): Promise<Files>;
  releasedVersions(major: string): Promise<string[]>;
  readArchive(version: string): Promise<Files>;
  compareDeclarations(before: Files, after: Files): Promise<string[]>;
  unexpected(version: string, problems: readonly string[]): string[];
}
const script = fileURLToPath(
  new URL("../../scripts/contracts.mjs", import.meta.url),
);
const threads = "plugin-sdk/bundled-types/bb-plugin-sdk-next.d.ts";
const root = "plugin-sdk/bundled-types/bb-plugin-sdk.d.ts";
let contracts: Contracts;
let current: Files;

beforeAll(async () => {
  contracts = (await import(script)) as Contracts;
  current = await contracts.currentDeclarations();
}, 60_000);

async function change(file: string, from: string, to: string) {
  const text = current[file]!;
  expect(text.split(from)).toHaveLength(2);
  return contracts.compareDeclarations(current, {
    ...current,
    [file]: text.replace(from, to),
  });
}

describe(
  "the check that keeps released contracts working",
  { timeout: 180_000 },
  () => {
    const send =
      "send(threadId: string, input: ThreadInput, options?: SendOptions): ReturnType<Api";

    it("keeps plugins written for every release of this major version working", async () => {
      const released = await contracts.releasedVersions(
        PLUGIN_API_VERSION.split(".")[0]!,
      );
      expect(released).toContain(PLUGIN_API_VERSION);
      for (const version of released)
        expect({
          version,
          problems: contracts.unexpected(
            version,
            await contracts.compareDeclarations(
              await contracts.readArchive(version),
              current,
            ),
          ),
        }).toEqual({ version, problems: [] });
    });

    it("accepts a new member and a new optional argument", async () => {
      expect(
        await change(
          threads,
          send,
          send
            .replace("send(", "brandNew(): void;\n    send(")
            .replace("SendOptions)", "SendOptions, more?: { later: boolean })"),
        ),
      ).toEqual([]);
    });

    it("rejects a removed or renamed member", async () => {
      expect(
        await change(threads, send, send.replace("send(", "post(")),
      ).toEqual(["server.Threads.send was removed"]);
    });

    it("rejects a new required argument, and an argument that takes less", async () => {
      expect(
        await change(
          threads,
          send,
          send.replace("options?: SendOptions", "options: SendOptions"),
        ),
      ).toContain("server.Threads.send needs more arguments");
      expect(
        await change(
          threads,
          send,
          send.replace("input: ThreadInput", "input: { text: string }"),
        ),
      ).toEqual([
        "server.Threads.send no longer accepts argument 2: ThreadInput",
      ]);
    });

    it("rejects a removed event", async () => {
      expect(
        await change(
          "plugin/dist/core.d.ts",
          '    idle: Happened<"thread.idle">;',
          "",
        ),
      ).toEqual(["threads/idle was removed"]);
    });

    it("rejects an event or hook that listeners can no longer handle", async () => {
      const payload = `"thread.idle": {
        thread: ThreadResponse;
        lastAssistantText: string | null;`;
      expect(
        await change(root, payload, payload.replace("string | null", "number")),
      ).toEqual([
        expect.stringMatching(/^ctx\.on\("threads\/idle"\) no longer calls/),
      ]);
      expect(
        await change(root, payload, payload.replace("{", "{\n more: string;")),
      ).toEqual([]);
    });

    it("refuses to compare when an import cannot be found", async () => {
      await expect(
        change(threads, 'from "zod/v4/core"', 'from "zod/v4/gone"'),
      ).rejects.toThrow("imports zod/v4/gone, which was not found");
    });

    it("rejects a removed export", async () => {
      expect(
        await change("plugin/dist/server.d.ts", "as Refusal", "as Refused"),
      ).toContain("@get-bb/plugin/server: Refusal was removed");
    });
  },
);
