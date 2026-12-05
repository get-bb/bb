import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeAppDatabase } from "@bb-box/agents-runtime/node";
import { describe, expect, it } from "vitest";
import { migrateAppDatabase } from "../src/app/schema.ts";
import {
  admitMember,
  isMember,
  listPeople,
  type Member,
  mayRemoveThread,
  peopleOfThread,
  removeMember,
  threadAccess,
  threadRefusal,
} from "../src/app/access.ts";

const person = (id: string, role: Member["role"] = "member"): Member => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  email: `${id}@example.com`,
  role,
});
const sawyer = person("sawyer");
const maya = person("maya", "owner");
const jon = person("jon");
const priya = person("priya");

async function database() {
  const { app } = openNodeAppDatabase(
    join(mkdtempSync(join(tmpdir(), "dc-teams-")), "app.sqlite"),
  );
  await migrateAppDatabase(app);
  return app;
}

/** The server's members, with Maya its owner and Sawyer and Jon members, as the platform says. */
async function team(db: Awaited<ReturnType<typeof database>>) {
  for (const [at, who] of [maya, sawyer, jon].entries())
    await admitMember(db, who, 1_000 + at);
}

describe("the members", () => {
  it("are everyone the platform has said is a member, with the role it said last", async () => {
    const db = await database();
    await team(db);
    expect(
      (await listPeople(db)).map((member) => [member.name, member.email]),
    ).toEqual([
      ["Maya", "maya@example.com"],
      ["Sawyer", "sawyer@example.com"],
      ["Jon", "jon@example.com"],
    ]);
    // Someone the platform has not said is a member is not one.
    expect(await isMember(db, priya.id)).toBe(false);
    expect(await isMember(db, "jon")).toBe(true);
    // What the platform says next is what is kept: a new name, a new role.
    await admitMember(db, { ...jon, name: "Jonathan", role: "owner" });
    expect(
      (await listPeople(db)).find((member) => member.id === "jon"),
    ).toMatchObject({
      name: "Jonathan",
    });
    const role = await db.get<{ role: string }>(
      "SELECT role FROM agents_people WHERE id = 'jon'",
    );
    expect(role?.role).toBe("owner");
    // Someone it removed is not listed, and nothing it says after admits them again.
    await removeMember(db, "jon");
    expect(await isMember(db, "jon")).toBe(false);
    expect(await admitMember(db, jon)).toBe(false);
    expect((await listPeople(db)).map((member) => member.id)).toEqual([
      "maya",
      "sawyer",
    ]);
  });

  it("all read a shared thread, only its creator writes in it, and a private one is its creator's alone", async () => {
    const db = await database();
    await team(db);
    const thread = (threadId: string, createdBy: string, hidden = 0) =>
      db.run(
        `INSERT INTO agents_threads (id, kind, title, status, private, created_by, owner_id,
           model, thinking, created_at, updated_at) VALUES (?, 'chat', 't', 'idle', ?, ?, ?, 'echo/echo-1', 'medium', 1, 1)`,
        threadId,
        hidden,
        createdBy,
        createdBy,
      );
    const part = (threadId: string, userId: string, role: string) =>
      db.run(
        "INSERT INTO agents_thread_users (thread_id, user_id, role) VALUES (?, ?, ?)",
        threadId,
        userId,
        role,
      );
    const refusal = async (
      userId: string,
      threadId: string,
      need: "read" | "write" | "manage",
    ) => threadRefusal(db, (await threadAccess(db, userId, threadId))!, need);
    await thread("shared", "sawyer");
    await thread("mine", "sawyer", 1);
    await thread("secret", "jon", 1);

    // A thread that is not private is read by every member, and written in by its creator alone.
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({
      role: "member",
      part: null,
      writes: false,
    });
    expect(await threadAccess(db, "sawyer", "shared")).toMatchObject({
      part: "owner",
      writes: true,
    });
    const only = "Only Sawyer, who created this thread, can write in it.";
    expect(await refusal("jon", "shared", "read")).toBeNull();
    expect(await refusal("jon", "shared", "write")).toBe(only);
    expect(await refusal("jon", "shared", "manage")).toBe(only);
    // The server's owner reads it, writes nothing in it, and may delete it.
    expect(await refusal("maya", "shared", "write")).toBe(only);
    expect(await refusal("maya", "shared", "manage")).toBeNull();
    expect(await refusal("sawyer", "shared", "write")).toBeNull();
    expect(await refusal("sawyer", "shared", "manage")).toBeNull();
    expect(await threadAccess(db, "priya", "shared")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "mine")).toMatchObject({
      role: "member",
      part: "owner",
      writes: true,
    });
    expect(await threadAccess(db, "maya", "mine")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "nothing")).toBeUndefined();

    // A private thread is its creator's alone: not even the server's owner reads it, and a row
    // of watching, or from when people were invited, is not enough.
    expect(await threadAccess(db, "jon", "secret")).toMatchObject({
      private: true,
    });
    expect(await threadAccess(db, "maya", "secret")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "secret")).toBeUndefined();
    expect(await peopleOfThread(db, "secret")).toEqual(["jon"]);
    await part("secret", "sawyer", "watcher");
    expect(await threadAccess(db, "sawyer", "secret")).toBeUndefined();
    await db.run(
      "UPDATE agents_thread_users SET role = 'collaborator' WHERE thread_id = 'secret'",
    );
    expect(await threadAccess(db, "sawyer", "secret")).toBeUndefined();
    expect(await peopleOfThread(db, "secret")).toEqual(["jon"]);
    // The server's owner may not delete what they cannot see.
    expect(
      mayRemoveThread({
        ...(await threadAccess(db, "jon", "secret"))!,
        role: "owner",
        part: null,
        writes: false,
      }),
    ).toBe(false);

    // A watcher of a shared thread is a reader who keeps it in their inbox. A thread another
    // thread started is read as its parent is.
    await part("shared", "jon", "watcher");
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({
      part: "watcher",
      writes: false,
    });
    await db.run(
      "UPDATE agents_thread_users SET role = 'collaborator' WHERE thread_id = 'shared'",
    );
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({
      part: null,
      writes: false,
    });
    await thread("child", "sawyer");
    await db.run(
      "UPDATE agents_threads SET parent_id = 'shared', kind = 'sub' WHERE id = 'child'",
    );
    expect(await threadAccess(db, "jon", "child")).toMatchObject({
      part: null,
      writes: false,
    });
    expect(await threadAccess(db, "sawyer", "child")).toMatchObject({
      part: "owner",
    });
    expect(await threadAccess(db, "maya", "child")).toMatchObject({
      part: null,
      writes: false,
    });
    await db.run("DELETE FROM agents_thread_users WHERE thread_id = 'shared'");

    // Deleting a thread is for whoever started it and, for a shared one, the server's owner.
    expect(mayRemoveThread((await threadAccess(db, "jon", "shared"))!)).toBe(
      false,
    );
    expect(mayRemoveThread((await threadAccess(db, "sawyer", "shared"))!)).toBe(
      true,
    );
    expect(mayRemoveThread((await threadAccess(db, "maya", "shared"))!)).toBe(
      true,
    );
    expect((await peopleOfThread(db, "shared")).sort()).toEqual([
      "jon",
      "maya",
      "sawyer",
    ]);
    expect(await peopleOfThread(db, "mine")).toEqual(["sawyer"]);

    // Removed, out of every thread, their own private ones included.
    await removeMember(db, "jon");
    expect(await threadAccess(db, "jon", "shared")).toBeUndefined();
    expect(await threadAccess(db, "jon", "secret")).toBeUndefined();
  });
});
