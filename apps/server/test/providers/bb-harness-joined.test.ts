import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID, type PromptInput } from "@bb/domain";
import {
  FIXTURE_TOOLS,
  writeToolFixture,
} from "../helpers/plugin-tool-fixture.js";
import {
  completedItems,
  installBbHarness,
  lastAnswer,
  listen,
  scriptLine,
  scriptRow,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  toolItems,
  toolLine,
  type ToolMode,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  storedRows,
  waitFor,
  waitForStatus,
  type StoredRow,
} from "../helpers/server-placed.js";
import {
  acceptedAt,
  completedAt,
  queued,
  requestOf,
  sendAs,
  timeline,
  toolRunning,
  userTexts,
  type SendResult,
} from "../helpers/steer.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const NOTES = "Quarterly notes\nRevenue rose by a tenth.\n";

interface Uploaded {
  type: "localImage" | "localFile";
  path: string;
  name: string;
  sizeBytes: number;
}

interface SentBlock {
  type: string;
  text?: string;
  mimeType?: string;
  bytes?: number;
  sha256?: string;
}

function png(size: number): Uint8Array {
  const bytes = randomBytes(size);
  bytes.set(PNG_SIGNATURE, 0);
  return bytes;
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function text(value: string): PromptInput {
  return { type: "text", text: value, mentions: [] };
}

const WORK: Record<"direct" | "code-only", string> = {
  direct: toolLine("wait", { seconds: 4 }),
  "code-only": scriptLine(
    `await tools.wait({ seconds: 4 });\nreturn "the script ran to its end";`,
  ),
};

describe("bb harness: plugin tools, steers, pictures and sub-threads together", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let directory: string;
  let log: string;

  beforeEach(async () => {
    setSeam({});
    directory = await mkdtemp(join(tmpdir(), "bb-bb-harness-joined-"));
    log = join(directory, "fixture.log");
    writeFileSync(log, "");
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    await stopListening();
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
    await rm(directory, { recursive: true, force: true });
  });

  async function upload(
    name: string,
    bytes: Uint8Array,
    type: string,
  ): Promise<Uploaded> {
    const form = new FormData();
    form.append("file", new File([Buffer.from(bytes)], name, { type }));
    const response = await harness.app.request(
      `/api/v1/projects/${PERSONAL_PROJECT_ID}/attachments`,
      { method: "POST", body: form },
    );
    expect(response.status).toBe(201);
    return (await response.json()) as Uploaded;
  }

  async function working(mode: ToolMode, prompt: string): Promise<string> {
    await installBbHarness(harness, mode);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
    );
    await waitFor(
      "the tool to be running",
      () => toolRunning(harness, thread.id),
      SLOW,
    );
    return thread.id;
  }

  function sendInput(threadId: string, mode: string, input: PromptInput[]) {
    return api<SendResult>(harness, "POST", `/threads/${threadId}/send`, {
      input,
      mode,
    });
  }

  function lastMessageSent(threadId: string): SentBlock[] {
    const answer = lastAnswer(harness, threadId);
    expect(answer).toMatch(/^content: /u);
    const messages = JSON.parse(
      answer.slice("content: ".length),
    ) as SentBlock[][];
    return messages.at(-1) ?? [];
  }

  function textsOf(blocks: SentBlock[]): string {
    return blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }

  function rowsOfType(threadId: string, type: string): StoredRow[] {
    return storedRows(harness, threadId).filter((row) => row.type === type);
  }

  function said(): string[] {
    return readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean);
  }

  for (const mode of ["direct", "code-only"] as const) {
    it(`J1 (${mode}): a steer with a picture, a file and a picture too large to show: the model sees the picture byte for byte and the file's text in the turn it was in, and the person is warned in that turn of the one not shown`, async () => {
      const threadId = await working(mode, WORK[mode]);
      const small = png(40_000);
      const picture = await upload("chart.png", small, "image/png");
      const notes = await upload(
        "notes.txt",
        Buffer.from(NOTES, "utf8"),
        "text/plain",
      );
      const large = await upload("large.png", png(3_600_000), "image/png");
      expect(picture.type).toBe("localImage");
      expect(notes.type).toBe("localFile");

      await expect(
        sendInput(threadId, "steer", [
          text("/content"),
          picture as PromptInput,
          notes as PromptInput,
          large as PromptInput,
        ]),
      ).resolves.toMatchObject({ delivery: "sent" });
      await waitFor(
        "the warning to show while the steer is pending",
        () => rowsOfType(threadId, "provider/warning").length > 0,
        SLOW,
      );
      expect(completedTurns(harness, threadId)).toEqual([]);
      expect((await timeline(harness, threadId)).pendingSteers).toHaveLength(1);
      await waitForStatus(harness, threadId, "idle", SLOW);

      const rows = storedRows(harness, threadId);
      const started = rows.filter((row) => row.type === "turn/started");
      expect(started).toHaveLength(1);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
      const request = requestOf(rows, picture.path);
      expect(request.data.target).toEqual({
        kind: "steer",
        expectedTurnId: started[0]?.turnId,
      });
      const accepted = acceptedAt(rows, request.data.requestId);
      expect(accepted).toHaveLength(1);
      expect(
        completedAt(
          rows,
          (item) => item.tool === (mode === "direct" ? "wait" : "codemode"),
        ),
      ).toBeLessThan(accepted[0]!);

      const message = lastMessageSent(threadId);
      expect(message.filter((block) => block.type === "image")).toEqual([
        {
          type: "image",
          mimeType: "image/png",
          bytes: 40_000,
          sha256: sha(small),
        },
      ]);
      const told = textsOf(message);
      expect(told).toContain("Revenue rose by a tenth.");
      expect(told).toContain(
        `chart.png (image/png, 40.0 KB), id ${picture.path}: shown above as a picture.`,
      );
      expect(told).toContain(`id ${notes.path}: its text is above.`);
      expect(told).toContain(
        `id ${large.path}: a picture, not shown, because it is over 3.5 MB and it could not be decoded and made small enough; the file may be damaged.`,
      );

      const warnings = rowsOfType(threadId, "provider/warning");
      expect(warnings.map((row) => row.data.summary)).toEqual([
        "large.png was not shown to the model",
      ]);
      expect(warnings[0]?.turnId).toBe(started[0]?.turnId);
      expect(rows.indexOf(warnings[0]!)).toBeLessThan(accepted[0]!);
      expect((await timeline(harness, threadId)).pendingSteers).toEqual([]);
    }, 90_000);
  }

  it("J1: messages sent one straight after the other while the agent works reach it in the order they were sent", async () => {
    const threadId = await working("direct", WORK.direct);
    const sentTexts = ["one", "two", "three", "four", "five", "six"].map(
      (word) => `steer ${word}`,
    );
    for (const words of sentTexts) {
      await expect(
        sendAs(harness, threadId, "steer", words),
      ).resolves.toMatchObject({ delivery: "sent" });
    }
    await waitForStatus(harness, threadId, "idle", SLOW);
    const rows = storedRows(harness, threadId);
    const acceptedInOrder = sentTexts.map(
      (words) => acceptedAt(rows, requestOf(rows, words).data.requestId)[0],
    );
    expect(acceptedInOrder.every((at) => at !== undefined)).toBe(true);
    expect([...acceptedInOrder].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      acceptedInOrder,
    );
    expect(userTexts(await timeline(harness, threadId))).toEqual([
      WORK.direct,
      ...sentTexts,
    ]);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    expect(lastAnswer(harness, threadId)).toBe("echo: steer six");
  }, 90_000);

  it("J1: a queued message with a picture and a file starts the next turn, and the model sees the picture byte for byte and the file's text", async () => {
    const threadId = await working("direct", WORK.direct);
    const small = png(40_000);
    const picture = await upload("chart.png", small, "image/png");
    const notes = await upload(
      "notes.txt",
      Buffer.from(NOTES, "utf8"),
      "text/plain",
    );
    await expect(
      sendInput(threadId, "queue-if-active", [
        text("/content"),
        picture as PromptInput,
        notes as PromptInput,
      ]),
    ).resolves.toMatchObject({
      delivery: "queued",
      queuedMessage: { waitingOn: { kind: "thread-busy" } },
    });
    expect(await queued(harness, threadId)).toHaveLength(1);
    expect(completedTurns(harness, threadId)).toEqual([]);

    await waitFor(
      "the queued message's turn to end",
      () => completedTurns(harness, threadId).length === 2,
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(await queued(harness, threadId)).toEqual([]);
    const rows = storedRows(harness, threadId);
    expect(requestOf(rows, picture.path).data.target).toMatchObject({
      kind: "new-turn",
    });
    const message = lastMessageSent(threadId);
    expect(message.filter((block) => block.type === "image")).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        bytes: 40_000,
        sha256: sha(small),
      },
    ]);
    expect(textsOf(message)).toContain("Revenue rose by a tenth.");
    expect(textsOf(message)).toContain(`id ${notes.path}: its text is above.`);
    expect(rowsOfType(threadId, "provider/warning")).toEqual([]);
  }, 90_000);

  it("J1: a child thread's report arrives while the parent's script waits for a plugin's tool: the tool is called once, the script goes on to its end, and the report joins the same turn after it", async () => {
    const root = await writeToolFixture(directory, { log });
    const entry = await harness.pluginService.installPath(root);
    expect(entry.statusDetail ?? entry.status).toBe("running");
    await installBbHarness(harness, "code-only");
    const parent = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      scriptLine(
        [
          `await tools.${FIXTURE_TOOLS.note}({ text: "before the child" });`,
          `const slow = await tools.${FIXTURE_TOOLS.slow}({ ms: 5000, tag: "j1" });`,
          `const after = await tools.${FIXTURE_TOOLS.note}({ text: "after the child" });`,
          `return slow + " / " + after;`,
        ].join("\n"),
      ),
    );
    await waitFor(
      "the plugin's slow tool to be in flight",
      () => said().includes("slow-started j1"),
      SLOW,
    );
    const child = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "hello from the child",
      { parentThreadId: parent.id, title: "The child" },
    );
    await waitForStatus(harness, child.id, "idle", SLOW);
    expect(said()).not.toContain("slow-finished j1");
    expect(completedTurns(harness, parent.id)).toEqual([]);
    await waitForStatus(harness, parent.id, "idle", SLOW);

    const rows = storedRows(harness, parent.id);
    const started = rows.filter((row) => row.type === "turn/started");
    expect(started).toHaveLength(1);
    expect(completedTurns(harness, parent.id)).toEqual(["completed"]);
    const notices = rows.filter(
      (row) =>
        row.type === "client/turn/requested" &&
        row.data.systemMessageKind === "child-completed",
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.data).toMatchObject({
      initiator: "system",
      systemMessageSubject: { kind: "thread", threadId: child.id },
      target: { kind: "auto", expectedTurnId: started[0]?.turnId },
    });
    const noticeText = (notices[0]?.data.input as { text?: string }[])
      .map((item) => item.text ?? "")
      .join("");
    expect(noticeText).toContain("echo: hello from the child");
    const accepted = acceptedAt(rows, notices[0]?.data.requestId);
    expect(accepted).toHaveLength(1);
    expect(completedAt(rows, (item) => item.tool === "codemode")).toBeLessThan(
      accepted[0]!,
    );

    expect(
      said().filter(
        (line) => line.startsWith("slow-") || line.includes("the child"),
      ),
    ).toEqual([
      `note ${parent.id} before the child`,
      "slow-started j1",
      "slow-finished j1",
      `note ${parent.id} after the child`,
    ]);
    const script = scriptRow(toolItems(completedItems(harness, parent.id)));
    expect(script).toMatchObject({ status: "completed" });
    expect(String(script?.result)).toContain(
      "slow done: j1 / noted: after the child",
    );
    expect(lastAnswer(harness, parent.id)).toBe(`echo: ${noticeText}`);
  }, 90_000);
});
