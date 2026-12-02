import { personalWorkspaceId } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditMasker } from "../credentials/mask.ts";
import { type Bb, deployment, newThread, settled } from "./helpers.ts";

type Line = { op: string; input: string | null; caller: { thread: string | null } };

describe("a line of the audit log, for a call of any scope", () => {
  let bb: Bb;
  let teamId: string;
  const TEAMS = "npm_team_value_0123456789";
  const FILE = "file_value_abcdef0123";
  const OWN = "ghp_sawyers_own_value_42";
  const CONTENT = `API_KEY=${FILE}\nREGION=eu-west-1\n`;

  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" });
    teamId = (
      await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    ).id;
  });
  afterAll(() => bb.close());

  /** The workspace's log once it holds a line of each of these operations. */
  const lines = async (workspaceId: string, ...ops: string[]): Promise<Line[]> =>
    vi.waitFor(async () => {
      const { records } = await bb.api<{ records: Line[] }>(
        "sawyer",
        "GET",
        `/api/v1/audit?workspaceId=${encodeURIComponent(workspaceId)}&limit=500`,
      );
      for (const op of ops) expect(records.map((one) => one.op)).toContain(op);
      return records;
    });
  const store = (workspaceId: string, scope: "workspace" | "personal", item: object) =>
    bb.api("sawyer", "PUT", "/api/v1/credentials", {
      scope,
      workspaceId,
      inject: "always",
      ...item,
    });
  const notes = (workspaceId: string, text: string) =>
    bb.api("sawyer", "PUT", "/api/v1/memory/notes", { workspaceId, notes: text });

  it("keeps neither a field its contract marks secret nor a stored value typed elsewhere, where the call is the workspace's", async () => {
    // Storing a credential is a call beside the workspace, and its value is a `secret` field.
    await store(teamId, "workspace", { kind: "env", name: "NPM_TOKEN", value: TEAMS });
    await store(teamId, "workspace", { kind: "file", path: "~/.env", content: CONTENT });
    // So is writing the workspace's notes, whose text is no secret field: free text.
    await notes(teamId, `Publish with ${TEAMS}, and the key is ${FILE}.`);
    const kept = await lines(teamId, "credentials.set", "memory.setNotes");
    const all = JSON.stringify(kept);
    expect(all).not.toContain(TEAMS);
    expect(all).not.toContain(FILE);
    const set = kept.filter((one) => one.op === "credentials.set");
    expect(set).toHaveLength(2);
    expect(set.map((one) => one.caller.thread)).toEqual([null, null]);
    expect(set.some((one) => one.input!.includes('"value":"[secret]"'))).toBe(true);
    expect(set.some((one) => one.input!.includes('"content":"[secret]"'))).toBe(true);
    const wrote = kept.find((one) => one.op === "memory.setNotes")!;
    expect(wrote.caller.thread).toBeNull();
    expect(JSON.parse(wrote.input!).notes).toBe(
      "Publish with ‹NPM_TOKEN›, and the key is ‹~/.env:API_KEY›.",
    );

    // A file's whole content, line breaks and all, as JSON writes it.
    await notes(teamId, `The file reads:\n${CONTENT}`);
    await vi.waitFor(async () => {
      const again = (await lines(teamId)).filter((one) => one.op === "memory.setNotes");
      expect(again).toHaveLength(2);
      expect(JSON.stringify(again)).not.toContain(FILE);
      expect(JSON.stringify(again)).not.toContain("eu-west-1");
    });
  });

  it("keeps none where the call is a thread's, the thread owner's own values among them", async () => {
    await store(personalWorkspaceId("sawyer"), "personal", {
      kind: "env",
      name: "GH_PAT",
      value: OWN,
    });
    const thread = await newThread(bb, "sawyer", { workspaceId: teamId });
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: `Use ${OWN} and ${TEAMS}.`,
      requestId: "audit-mask-1",
    });
    await bb.follow("sawyer", thread.id, settled);
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, { title: `About ${TEAMS}` });
    const kept = await vi.waitFor(async () => {
      const found = (await lines(teamId)).filter((one) => one.caller.thread === thread.id);
      expect(found.map((one) => one.op)).toEqual(
        expect.arrayContaining(["threads.send", "threads.update"]),
      );
      return found;
    });
    expect(JSON.stringify(kept)).not.toContain(OWN);
    expect(JSON.stringify(kept)).not.toContain(TEAMS);
    expect(JSON.parse(kept.find((one) => one.op === "threads.send")!.input!).text).toBe(
      "Use ‹GH_PAT› and ‹NPM_TOKEN›.",
    );
    expect(JSON.parse(kept.find((one) => one.op === "threads.update")!.input!).title).toBe(
      "About ‹NPM_TOKEN›",
    );
  });

  it("keeps none in a person's own workspace, whose store is their own", async () => {
    const own = personalWorkspaceId("sawyer");
    await notes(own, `My token is ${OWN}.`);
    const kept = await lines(own, "memory.setNotes");
    expect(JSON.stringify(kept)).not.toContain(OWN);
    expect(JSON.parse(kept.find((one) => one.op === "memory.setNotes")!.input!).notes).toBe(
      "My token is ‹GH_PAT›.",
    );
  });
});

describe("the masker of a line of the audit log", () => {
  const mask = auditMasker([
    { name: "TOKEN", value: "tok_0123456789" },
    { name: "PEM", value: 'line "one"\nline two' },
  ]);
  it("finds a value as it is, and as JSON writes it inside a string", () => {
    expect(mask('{"text":"use tok_0123456789 now"}')).toBe('{"text":"use ‹TOKEN› now"}');
    expect(mask(JSON.stringify({ text: 'key: line "one"\nline two.' }))).toBe(
      '{"text":"key: ‹PEM›."}',
    );
  });
  it("takes out the start of a value left where the input was cut", () => {
    expect(mask('{"text":"it is tok_01234…')).toBe('{"text":"it is …');
    expect(mask('{"text":"nothing here…')).toBe('{"text":"nothing here…');
    expect(mask('{"text":"whole tok_0123456789 and more…')).toBe(
      '{"text":"whole ‹TOKEN› and more…',
    );
    // Whatever could be the start of a value goes, a single letter too: the line was cut anyway.
    expect(mask('{"text":"then cut…')).toBe('{"text":"then cu…');
  });
});
