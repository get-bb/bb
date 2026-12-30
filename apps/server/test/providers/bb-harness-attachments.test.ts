import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, listStoredEventRows } from "@bb/db";
import { PERSONAL_PROJECT_ID, type PromptInput } from "@bb/domain";
import {
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PLUGIN_ROOT,
  completedItems,
  connectMachine,
  endNaps,
  installBbHarness,
  lastAnswer,
  listen,
  loadHostHandlers,
  scriptLine,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  setToolMode,
  toolItems,
  toolLine,
  type Machine,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  storedRows,
  waitFor,
  waitForStatus,
  type ThreadBody,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface Uploaded {
  type: "localImage" | "localFile";
  path: string;
  name: string;
  mimeType?: string;
  sizeBytes: number;
  sourceProjectId?: string;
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

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

function photoPng(width: number, height: number): Uint8Array {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  let seed = 5;
  for (let y = 0; y < height; y++) {
    for (let x = 1; x < row; x++) {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      raw[y * row + x] = (seed >>> 16) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function text(value: string): PromptInput {
  return { type: "text", text: value, mentions: [] };
}

function attached(file: Uploaded): PromptInput {
  return file as PromptInput;
}

async function filesNamed(root: string, name: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile() && entry.name.startsWith(name)) {
      found.push(join(entry.parentPath, entry.name));
    }
  }
  return found;
}

describe("pictures and files sent to bb harness", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let directory: string;
  let machine: Machine | null;

  beforeEach(async () => {
    await loadHostHandlers();
    setSeam({});
    machine = null;
    directory = await mkdtemp(join(tmpdir(), "bb-bb-harness-files-"));
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
    await installBbHarness(harness, "direct");
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    machine?.stop();
    await stopListening();
    await harness.cleanup();
    endNaps();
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

  async function start(
    input: PromptInput[],
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const thread = await api<ThreadBody>(harness, "POST", "/threads", {
      origin: "app",
      projectId: PERSONAL_PROJECT_ID,
      providerId: BB_HARNESS_PROVIDER_ID,
      input,
      environment: { type: "project-default" },
      ...extra,
    });
    expect(thread.environmentId).toBeNull();
    return thread.id;
  }

  async function sendInput(threadId: string, input: PromptInput[]) {
    await api(harness, "POST", `/threads/${threadId}/send`, {
      input,
      mode: "auto",
    });
  }

  async function turns(threadId: string, count: number): Promise<void> {
    await waitFor(
      `${count} finished turns`,
      () => completedTurns(harness, threadId).length >= count,
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
  }

  function sent(threadId: string): SentBlock[][] {
    const answer = lastAnswer(harness, threadId);
    expect(answer).toMatch(/^content: /u);
    return JSON.parse(answer.slice("content: ".length)) as SentBlock[][];
  }

  function images(blocks: SentBlock[]): SentBlock[] {
    return blocks.filter((block) => block.type === "image");
  }

  function texts(blocks: SentBlock[]): string {
    return blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }

  function warnings(threadId: string): Record<string, unknown>[] {
    return storedRows(harness, threadId)
      .filter((row) => row.type === "provider/warning")
      .map((row) => row.data);
  }

  it("names a picture the message refers to, also when an edit adds it", async () => {
    const picture = await upload("shot.png", png(2_000), "image/png");
    const label = `[Image 1: ${picture.path}]`;
    const referring: PromptInput[] = [
      {
        type: "text",
        text: "/content @Image 1",
        mentions: [
          {
            start: 9,
            end: 17,
            resource: {
              kind: "attachment",
              path: picture.path,
              label: "Image 1",
            },
          },
        ],
      },
      attached(picture),
    ];
    const threadId = await start(referring);
    await turns(threadId, 1);
    expect(texts(sent(threadId)[0] ?? [])).toContain(label);

    await sendInput(threadId, [text("no picture yet")]);
    await turns(threadId, 2);
    const request = listStoredEventRows(harness.db, {
      threadId,
      afterSequence: 0,
    })
      .filter((row) => row.type === "client/turn/requested")
      .at(-1);
    await api(harness, "POST", `/threads/${threadId}/edit-message`, {
      operationId: "add-picture",
      expectedRequestSequence: request!.sequence,
      input: referring,
    });
    await waitFor(
      "the edited message's answer",
      () => lastAnswer(harness, threadId).startsWith("content: "),
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(texts(sent(threadId).at(-1) ?? [])).toContain(label);
  }, 60_000);

  it("I1: an attached picture reaches a model that sees pictures byte for byte, a later message's too, and pi's file keeps only a reference to each", async () => {
    const first = png(300_000);
    const second = png(200_000);
    const one = await upload("first.png", first, "image/png");
    expect(one).toMatchObject({ type: "localImage", sizeBytes: 300_000 });
    const threadId = await start([text("/content"), attached(one)]);
    await turns(threadId, 1);

    const [request] = sent(threadId);
    expect(images(request ?? [])).toEqual([
      {
        type: "image",
        mimeType: "image/png",
        bytes: 300_000,
        sha256: sha(first),
      },
    ]);
    expect(texts(request ?? [])).toContain(
      `first.png (image/png, 300.0 KB), id ${one.path}: shown above as a picture.`,
    );
    expect(warnings(threadId)).toEqual([]);
    const requested = storedRows(harness, threadId).find(
      (row) => row.type === "client/turn/requested",
    );
    expect(JSON.stringify(requested?.data)).toContain(one.path);

    const two = await upload("second.png", second, "image/png");
    await sendInput(threadId, [text("/content"), attached(two)]);
    await turns(threadId, 2);
    const later = sent(threadId);
    expect(later.flatMap(images).map((block) => block.sha256)).toEqual([
      sha(first),
      sha(second),
    ]);

    const stored = await filesNamed(harness.config.dataDir, "harness.sqlite");
    expect(stored.length).toBeGreaterThan(0);
    const piece = Buffer.from(first.subarray(1_000, 1_300)).toString("base64");
    for (const file of stored) {
      expect((await readFile(file)).toString("latin1")).not.toContain(piece);
    }
    const kept = await filesNamed(
      join(harness.config.dataDir, "attachments"),
      "first",
    );
    expect(kept).toHaveLength(1);
    expect(sha(await readFile(kept[0] ?? ""))).toBe(sha(first));
  }, 90_000);

  it("I1: on a model that cannot see pictures, the model is told a picture was attached and the person sees a warning", async () => {
    const picture = await upload("chart.png", png(5_000), "image/png");
    const threadId = await start([text("/content"), attached(picture)], {
      model: "echo-text",
    });
    await turns(threadId, 1);

    const [request] = sent(threadId);
    expect(images(request ?? [])).toEqual([]);
    expect(texts(request ?? [])).toContain(
      `chart.png (image/png, 5.0 KB), id ${picture.path}: a picture, not shown, because the model in use cannot see pictures.`,
    );
    expect(warnings(threadId)).toEqual([
      expect.objectContaining({
        summary: "chart.png was not shown to the model",
        details:
          "Echo (text only) cannot see pictures. It was told a picture was attached.",
      }),
    ]);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
  }, 60_000);

  it("I1: a photo over 3.5 MB is made smaller, the smaller copy is kept with the thread's attachments, and the model sees that copy", async () => {
    const photo = photoPng(1400, 1000);
    expect(photo.length).toBeGreaterThan(3_538_944);
    const large = await upload("photo.png", photo, "image/png");
    const threadId = await start([text("/content"), attached(large)]);
    await turns(threadId, 1);

    const [request] = sent(threadId);
    const [shown] = images(request ?? []);
    expect(images(request ?? [])).toHaveLength(1);
    expect(shown).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(shown?.bytes).toBeLessThanOrEqual(3_538_944);
    const said = texts(request ?? []);
    expect(said).toContain(
      `photo.png (image/png, ${(photo.length / 1_000_000).toFixed(1)} MB), id ${large.path}: shown above as a picture, made smaller to `,
    );
    expect(said).toMatch(
      /made smaller to \d+x\d+ \(image\/jpeg, [\d.]+ (KB|MB)\)\./u,
    );
    expect(warnings(threadId)).toEqual([]);
    const kept = await filesNamed(
      join(harness.config.dataDir, "attachments"),
      "photo-smaller",
    );
    expect(kept).toHaveLength(1);
    expect(sha(await readFile(kept[0] ?? ""))).toBe(shown?.sha256);
  }, 90_000);

  it.skipIf(process.platform === "win32")(
    "I1: the built plugin makes a photo over 3.5 MB smaller in the picture worker it carries",
    async () => {
      const bundle = join(directory, "bundle");
      await cp(join(BB_HARNESS_PLUGIN_ROOT, ".bundled-runtime"), bundle, {
        recursive: true,
      });
      expect(existsSync(join(bundle, "dist", "picture-worker.js"))).toBe(true);
      const manifestPath = join(bundle, "package.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        name: string;
      };
      manifest.name = "bb-plugin-harness-bundle-copy";
      await writeFile(manifestPath, JSON.stringify(manifest));
      await harness.pluginService.setEnabled(BB_HARNESS_PLUGIN_ID, false);
      const entry = await harness.pluginService.installPath(bundle);
      expect(entry.statusDetail ?? entry.status).toBe("running");
      expect(entry.rootDir).toBe(bundle);

      const photo = photoPng(1400, 1000);
      const large = await upload("photo.png", photo, "image/png");
      const threadId = await start([text("/content"), attached(large)]);
      await turns(threadId, 1);

      const [request] = sent(threadId);
      const [shown] = images(request ?? []);
      expect(shown).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      expect(shown?.bytes).toBeLessThanOrEqual(3_538_944);
      expect(texts(request ?? [])).toContain(
        `id ${large.path}: shown above as a picture, made smaller to `,
      );
      expect(warnings(threadId)).toEqual([]);
    },
    120_000,
  );

  it("I1: a picture over 3.5 MB that cannot be made smaller and a ninth picture in one message are not shown, and the model and the person are told of each", async () => {
    const large = await upload("large.png", png(3_600_000), "image/png");
    const small: Uploaded[] = [];
    for (let index = 1; index <= 9; index++) {
      small.push(await upload(`small-${index}.png`, png(2_000), "image/png"));
    }
    const threadId = await start([
      text("/content"),
      attached(large),
      ...small.map(attached),
    ]);
    await turns(threadId, 1);

    const [request] = sent(threadId);
    expect(images(request ?? [])).toHaveLength(8);
    const said = texts(request ?? []);
    expect(said).toContain(
      `large.png (image/png, 3.6 MB), id ${large.path}: a picture, not shown, because it is over 3.5 MB and it could not be decoded and made small enough; the file may be damaged.`,
    );
    expect(said).toContain(
      `small-9.png (image/png, 2.0 KB), id ${small[8]?.path}: a picture, not shown, because a message shows at most 8.`,
    );
    expect(warnings(threadId).map((warning) => warning.summary)).toEqual([
      "large.png was not shown to the model",
      "small-9.png was not shown to the model",
    ]);
  }, 90_000);

  it("I1: a long thread's request carries its newest pictures within 12 MB, and says where older ones were left out", async () => {
    const pictures = [png(3_400_000), png(3_400_000), png(3_400_000)];
    const uploads: Uploaded[] = [];
    for (const [index, bytes] of pictures.entries()) {
      uploads.push(await upload(`shot-${index + 1}.png`, bytes, "image/png"));
    }
    const threadId = await start([text("first"), attached(uploads[0]!)]);
    await turns(threadId, 1);
    await sendInput(threadId, [text("/content"), attached(uploads[1]!)]);
    await turns(threadId, 2);
    expect(
      sent(threadId)
        .flatMap(images)
        .map((block) => block.sha256),
    ).toEqual([sha(pictures[0]!), sha(pictures[1]!)]);

    await sendInput(threadId, [text("/content"), attached(uploads[2]!)]);
    await turns(threadId, 3);
    const request = sent(threadId);
    expect(request.flatMap(images).map((block) => block.sha256)).toEqual([
      sha(pictures[2]!),
    ]);
    const said = request.map(texts).join("\n");
    for (const name of ["shot-1.png", "shot-2.png"]) {
      expect(said).toContain(
        `[The picture ${name} (image/png, 3.4 MB) was here. It is left out of this request to keep the request small; what was said about it still stands.]`,
      );
    }
  }, 120_000);

  for (const kind of ["a clean stop", "a crash"] as const) {
    it(`I1: a turn with a picture carries on after ${kind}, and the picture still reaches the model`, async () => {
      const bytes = png(150_000);
      const picture = await upload("diagram.png", bytes, "image/png");
      const threadId = await start([
        text(`${toolLine("wait", { seconds: 3 })}\n/content`),
        attached(picture),
      ]);
      await waitFor(
        "the wait to be under way",
        () =>
          storedRows(harness, threadId).some(
            (row) =>
              row.type === "item/toolCall/progress" &&
              row.data.message === "waited 1s of 3s",
          ),
        SLOW,
      );
      setSeam({ crashOnClose: kind === "a crash" });
      await stopListening();
      await harness.shutdown();
      setSeam({});
      const before = harness;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      await harness.pluginService.reload();

      await waitForStatus(harness, threadId, "idle", SLOW);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
      expect(sent(threadId).flatMap(images)).toEqual([
        {
          type: "image",
          mimeType: "image/png",
          bytes: 150_000,
          sha256: sha(bytes),
        },
      ]);
    }, 90_000);
  }

  it("I2: the model is told of every file by name, type and size; a text file up to 100 KB is given as text, a binary file and a larger text file are not", async () => {
    const notes = await upload(
      "notes.txt",
      Buffer.from("first line\nsecond line\n"),
      "text/plain",
    );
    const binary = await upload(
      "data.bin",
      randomBytes(2_048),
      "application/octet-stream",
    );
    const log = await upload(
      "big.log",
      Buffer.from("x".repeat(150_000)),
      "text/plain",
    );
    const threadId = await start([
      text("/content"),
      attached(notes),
      attached(binary),
      attached(log),
    ]);
    await turns(threadId, 1);

    const said = texts(sent(threadId)[0] ?? []);
    expect(said).toContain(
      '<attached-file name="notes.txt">\nfirst line\nsecond line\n\n</attached-file>',
    );
    expect(said).toContain(
      `- notes.txt (text/plain, 23 bytes), id ${notes.path}: its text is above.`,
    );
    expect(said).toContain(
      `- data.bin (application/octet-stream, 2.0 KB), id ${binary.path}: not shown.`,
    );
    expect(said).toContain(
      `- big.log (text/plain, 150.0 KB), id ${log.path}: not shown; text is shown up to 100.0 KB.`,
    );
    expect(said).toContain(
      "`save_attachment` puts an attached file on a machine, by its id.",
    );
    expect(said).not.toContain("x".repeat(1_000));
    expect(warnings(threadId)).toEqual([]);
  }, 60_000);

  it("I2: save_attachment puts an attached file on the machine it names, byte for byte, as a file-change row, called directly and from a script", async () => {
    machine = connectMachine(harness, "bee", {
      dataDir: join(directory, "daemon"),
    });
    const bytes = randomBytes(9_500_000);
    const file = await upload("archive.zip", bytes, "application/zip");
    const direct = join(directory, "direct", "archive.zip");
    const threadId = await start([
      text(
        toolLine("save_attachment", {
          attachment: file.path,
          machine: "bee",
          path: direct,
        }),
      ),
      attached(file),
    ]);
    await turns(threadId, 1);

    expect(sha(await readFile(direct))).toBe(sha(bytes));
    const chunks = machine.inputs.filter((call) => call.method === "putFile");
    expect(
      chunks.map((call) => (call.input as { offset: number }).offset),
    ).toEqual([0, 4 * 1024 * 1024, 8 * 1024 * 1024]);
    expect(toolItems(completedItems(harness, threadId))).toEqual([
      expect.objectContaining({
        type: "fileChange",
        status: "completed",
        changes: [{ path: `bee:${direct}`, kind: "add" }],
      }),
    ]);
    expect(lastAnswer(harness, threadId)).toContain(
      `Saved ${direct} on bee with archive.zip (9.5 MB).`,
    );

    await setToolMode(harness, "code-only");
    const scripted = join(directory, "scripted", "archive.zip");
    await sendInput(threadId, [
      text(
        scriptLine(
          `return await tools.save_attachment({ attachment: ${JSON.stringify(file.path)}, machine: "bee", path: ${JSON.stringify(scripted)} });`,
        ),
      ),
    ]);
    await turns(threadId, 2);
    expect(sha(await readFile(scripted))).toBe(sha(bytes));
    const rows = toolItems(completedItems(harness, threadId));
    const script = rows.find(
      (row) => row.type === "toolCall" && row.tool === "codemode",
    );
    expect(String(script?.result)).toContain(
      `"path":${JSON.stringify(scripted)}`,
    );
    expect(rows.at(-2)).toMatchObject({
      type: "fileChange",
      status: "completed",
      parentToolCallId: script?.id,
    });
  }, 120_000);

  it("I2: save_attachment needs a named machine, is refused on a machine limited below full access, and says so for an id that is not attached", async () => {
    machine = connectMachine(harness, "bee", {
      dataDir: join(directory, "daemon"),
    });
    const file = await upload(
      "report.pdf",
      randomBytes(4_000),
      "application/pdf",
    );
    const target = join(directory, "report.pdf");
    await api(harness, "PATCH", `/hosts/${machine.hostId}/permission-ceiling`, {
      maxPermissionMode: "accept-edits",
    });
    const threadId = await start([
      text(
        [
          toolLine("save_attachment", { attachment: file.path, path: target }),
          toolLine("save_attachment", {
            attachment: file.path,
            machine: "bee",
            path: target,
          }),
          toolLine("save_attachment", {
            attachment: "nothing-here.pdf",
            machine: "bee",
            path: target,
          }),
        ].join("\n"),
      ),
      attached(file),
    ]);
    await turns(threadId, 1);

    expect(existsSync(target)).toBe(false);
    expect(machine.methods.filter((method) => method === "putFile")).toEqual(
      [],
    );
    const rows = toolItems(completedItems(harness, threadId));
    expect(rows.map((row) => row.status)).toEqual([
      "failed",
      "failed",
      "failed",
    ]);
    const errors = rows.map((row) => String(row.error));
    expect(errors[0]).toMatch(/machine/u);
    expect(errors[1]).toBe(
      'The machine "bee" limits permission mode to accept-edits, and this agent only works with full access, so it cannot run commands or change files there. It can still read files there.',
    );
    expect(errors[2]).toContain(
      "There is no attached file with the id nothing-here.pdf in this thread",
    );
  }, 60_000);

  it("I2: a save cut off by a crash part way through is finished once after the restart", async () => {
    const daemonData = join(directory, "daemon");
    machine = connectMachine(harness, "bee", { dataDir: daemonData });
    const bytes = randomBytes(30_000_000);
    const file = await upload("dump.bin", bytes, "application/octet-stream");
    const target = join(directory, "out", "dump.bin");
    const threadId = await start([
      text(
        toolLine("save_attachment", {
          attachment: file.path,
          machine: "bee",
          path: target,
        }),
      ),
      attached(file),
    ]);
    await waitFor(
      "the first piece to reach the machine",
      () => machine?.methods.includes("putFile"),
      SLOW,
    );
    const hostId = machine.hostId;
    setSeam({ crashOnClose: true });
    await stopListening();
    await harness.shutdown();
    machine.stop();
    setSeam({});
    expect(existsSync(target)).toBe(false);
    const before = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: before.config.dataDir, db: before.db },
    });
    stopListening = await listen(harness);
    machine = connectMachine(harness, "bee", {
      id: hostId,
      dataDir: daemonData,
    });
    await harness.pluginService.reload();

    await waitForStatus(harness, threadId, "idle", 90_000);
    expect(sha(await readFile(target))).toBe(sha(bytes));
    expect(
      machine.inputs
        .filter((call) => call.method === "putFile")
        .map((call) => (call.input as { offset: number }).offset),
    ).toEqual(Array.from({ length: 8 }, (_, index) => index * 4 * 1024 * 1024));
    const puts = join(daemonData, "puts");
    const journal = await readdir(puts);
    expect(journal.filter((name) => name.endsWith(".part"))).toEqual([]);
    const entries = journal.filter((name) => name.endsWith(".json"));
    expect(entries).toHaveLength(1);
    expect(
      JSON.parse(await readFile(join(puts, entries[0] ?? ""), "utf8")),
    ).toMatchObject({ state: "done", path: target, size: 30_000_000 });
    const rows = toolItems(completedItems(harness, threadId));
    expect(rows).toEqual([
      expect.objectContaining({ type: "fileChange", status: "completed" }),
    ]);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
  }, 150_000);
});
