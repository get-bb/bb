import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { personalWorkspaceId } from "@do-code/protocol";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { describe, expect, it } from "vitest";
import { migrateAppDatabase } from "../src/app/schema.ts";
import {
  admitMember,
  ensureWorkspace,
  listWorkspaces,
  type Member,
  mayRemoveThread,
  peopleOfThread,
  threadAccess,
  threadRefusal,
} from "../src/app/teams.ts";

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
  const { app } = openNodeAppDatabase(join(mkdtempSync(join(tmpdir(), "dc-teams-")), "app.sqlite"));
  await migrateAppDatabase(app);
  return app;
}

/** The one workspace, with Maya its owner and Sawyer and Jon members, as the platform says. */
async function team(db: Awaited<ReturnType<typeof database>>) {
  const id = "ws_tidewater";
  await ensureWorkspace(db, { id, name: "Tidewater" }, 500);
  for (const [at, who] of [maya, sawyer, jon].entries()) await admitMember(db, id, who, 1_000 + at);
  return id;
}

describe("the workspace", () => {
  it("is the one workspace, with everyone the platform has said is in it, after their own", async () => {
    const db = await database();
    const id = await team(db);
    const [own, tidewater, ...others] = await listWorkspaces(db, jon);
    expect(own).toMatchObject({ id: personalWorkspaceId("jon"), kind: "personal", role: "owner" });
    expect(others).toEqual([]);
    expect(tidewater).toMatchObject({ id, name: "Tidewater", kind: "team", role: "member" });
    expect(tidewater!.members.map((member) => [member.name, member.email, member.role])).toEqual([
      ["Maya", "maya@example.com", "owner"],
      ["Sawyer", "sawyer@example.com", "member"],
      ["Jon", "jon@example.com", "member"],
    ]);
    // Someone the platform has not said is in it has their own and nothing more.
    expect(await listWorkspaces(db, priya)).toHaveLength(1);
    // What the platform says next is what is kept: a new name, a new role.
    await admitMember(db, id, { ...jon, name: "Jonathan", role: "owner" });
    const [, again] = await listWorkspaces(db, jon);
    expect(again).toMatchObject({ role: "owner" });
    expect(again!.members.find((member) => member.id === "jon")).toMatchObject({
      name: "Jonathan",
      role: "owner",
    });
    // And its name is the platform's.
    await ensureWorkspace(db, { id, name: "Tidewater Co" });
    expect((await listWorkspaces(db, jon))[1]).toMatchObject({ name: "Tidewater Co" });
  });

  it("lets the members of a thread's workspace reach it, a private one only whoever started it", async () => {
    const db = await database();
    const id = await team(db);
    const thread = (threadId: string, workspaceId: string, createdBy: string, hidden = 0) =>
      db.run(
        `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, owner_id,
           model, thinking, created_at, updated_at) VALUES (?, ?, 'chat', 't', 'idle', ?, ?, ?, 'echo/echo-1', 'medium', 1, 1)`,
        threadId,
        workspaceId,
        hidden,
        createdBy,
        createdBy,
      );
    const part = (threadId: string, userId: string, role: string) =>
      db.run(
        "INSERT INTO docode_thread_users (thread_id, user_id, role) VALUES (?, ?, ?)",
        threadId,
        userId,
        role,
      );
    await thread("shared", id, "sawyer");
    await thread("mine", personalWorkspaceId("sawyer"), "sawyer");
    await thread("secret", id, "jon", 1);

    // A team's thread that is not private is the team's: every member reads it and writes in
    // it, invited or not.
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({
      role: "member",
      workspaceId: id,
      part: null,
      writes: true,
    });
    expect(await threadAccess(db, "sawyer", "shared")).toMatchObject({
      part: "owner",
      writes: true,
    });
    expect(threadRefusal((await threadAccess(db, "jon", "shared"))!, "read")).toBeNull();
    expect(threadRefusal((await threadAccess(db, "jon", "shared"))!, "write")).toBeNull();
    expect(threadRefusal((await threadAccess(db, "maya", "shared"))!, "manage")).toBeNull();
    expect(threadRefusal((await threadAccess(db, "maya", "shared"))!, "write")).toBeNull();
    expect(threadRefusal((await threadAccess(db, "jon", "shared"))!, "manage")).toBeNull();
    expect(await threadAccess(db, "priya", "shared")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "mine")).toMatchObject({
      role: "owner",
      part: "owner",
      writes: true,
    });
    expect(await threadAccess(db, "maya", "mine")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "nothing")).toBeUndefined();

    // A private thread is its owner's and its collaborators': not even the workspace's owner reads it,
    // and watching it is not enough.
    expect(await threadAccess(db, "jon", "secret")).toMatchObject({ private: true });
    expect(await threadAccess(db, "maya", "secret")).toBeUndefined();
    expect(await threadAccess(db, "sawyer", "secret")).toBeUndefined();
    expect(await peopleOfThread(db, "secret")).toEqual(["jon"]);
    await part("secret", "sawyer", "watcher");
    expect(await threadAccess(db, "sawyer", "secret")).toBeUndefined();
    // Someone who may not write is told that only a private thread is kept to its people.
    expect(
      threadRefusal(
        { ...(await threadAccess(db, "jon", "secret"))!, part: null, writes: false },
        "write",
      ),
    ).toBe("Only a private thread's owner and the people they invited can do that");
    await db.run("UPDATE docode_thread_users SET role = 'collaborator' WHERE thread_id = 'secret'");
    expect(await threadAccess(db, "sawyer", "secret")).toMatchObject({
      part: "collaborator",
      writes: true,
    });
    expect((await peopleOfThread(db, "secret")).sort()).toEqual(["jon", "sawyer"]);

    // A watcher of a shared thread writes as every member does. A thread another thread started
    // has its parent's owner and collaborators.
    await part("shared", "jon", "watcher");
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({
      part: "watcher",
      writes: true,
    });
    await db.run("UPDATE docode_thread_users SET role = 'collaborator' WHERE thread_id = 'shared'");
    expect(await threadAccess(db, "jon", "shared")).toMatchObject({ writes: true });
    await thread("child", id, "sawyer");
    await db.run("UPDATE docode_threads SET parent_id = 'shared', kind = 'sub' WHERE id = 'child'");
    expect(await threadAccess(db, "jon", "child")).toMatchObject({ part: "collaborator" });
    expect(await threadAccess(db, "sawyer", "child")).toMatchObject({ part: "owner" });
    expect(await threadAccess(db, "maya", "child")).toMatchObject({ part: null, writes: true });
    await db.run("DELETE FROM docode_thread_users WHERE thread_id = 'shared'");

    // Deleting a thread is for whoever started it and for the workspace's owner.
    expect(mayRemoveThread((await threadAccess(db, "jon", "shared"))!)).toBe(false);
    expect(mayRemoveThread((await threadAccess(db, "sawyer", "shared"))!)).toBe(true);
    expect(mayRemoveThread((await threadAccess(db, "maya", "shared"))!)).toBe(true);
    expect((await peopleOfThread(db, "shared")).sort()).toEqual(["jon", "maya", "sawyer"]);
    expect(await peopleOfThread(db, "mine")).toEqual(["sawyer"]);

    // Out of the workspace, out of its threads, their own private ones included.
    await db.run("DELETE FROM docode_members WHERE workspace_id = ? AND user_id = 'jon'", id);
    expect(await threadAccess(db, "jon", "shared")).toBeUndefined();
    expect(await threadAccess(db, "jon", "secret")).toBeUndefined();
  });
});
