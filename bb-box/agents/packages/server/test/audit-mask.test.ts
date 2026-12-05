import type { AuditRecord } from "@bb-box/agents-plugin";
import { describe, expect, it } from "vitest";
import { maskedRecord, WITHHELD } from "../src/audit.ts";
import type { RealmHost } from "../src/realm.ts";

const entry: AuditRecord = {
  at: 1,
  op: "memory.setNotes",
  kind: "write",
  caller: {
    user: "sawyer",
    role: "owner",
    door: "http",
    person: true,
    thread: null,
    via: [],
  },
  hooks: [],
  outcome: "error",
  detail: "could not save hunter2-hunter2",
  durationMs: 1,
  input: '{"notes":"the password is hunter2-hunter2"}',
};
/** A realm whose plugins provide this as the audit log's masker, or nothing. */
const realm = (provider: (() => Promise<(text: string) => string>) | null) =>
  ({ kernel: { pick: () => provider } }) as unknown as RealmHost;
const never = (error: unknown) => {
  throw error;
};

describe("a line of the audit log before it is kept", () => {
  it("has stored values replaced in its input and its detail by what the realm provides", async () => {
    const mask = async () => (text: string) =>
      text.replaceAll("hunter2-hunter2", "‹PASSWORD›");
    const kept = await maskedRecord(entry, realm(mask), never);
    expect(kept.input).toBe('{"notes":"the password is ‹PASSWORD›"}');
    expect(kept.detail).toBe("could not save ‹PASSWORD›");
    expect(kept).toMatchObject({
      op: entry.op,
      caller: entry.caller,
      outcome: "error",
    });
  });
  it("is kept as it is where nothing keeps credentials, or there is no realm yet", async () => {
    expect(await maskedRecord(entry, realm(null), never)).toBe(entry);
    expect(await maskedRecord(entry, undefined, never)).toBe(entry);
  });
  it("is kept without its input and detail when the masker fails, and the failure is reported", async () => {
    const reported: unknown[] = [];
    const kept = await maskedRecord(
      entry,
      realm(async () => {
        throw new Error("the store could not be opened");
      }),
      (error) => reported.push(error),
    );
    expect(kept.input).toBe(WITHHELD);
    expect(kept.detail).toBe(WITHHELD);
    expect(kept).toMatchObject({ op: entry.op, caller: entry.caller });
    expect(reported).toHaveLength(1);
    // A line with neither has nothing to mask, and the masker is not asked.
    const bare = { ...entry, input: null, detail: null };
    expect(
      await maskedRecord(
        bare,
        realm(async () => {
          throw new Error("not asked");
        }),
        never,
      ),
    ).toBe(bare);
  });
});
