import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completedItems,
  connectMachine,
  FAST_ECHO,
  installBbHarness,
  lastAnswer,
  listen,
  loadHostHandlers,
  scriptLine,
  scriptRow,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  startedItems,
  toolItems,
  toolLine,
  type ItemRow,
  type Machine,
  type TestSeam,
  type ToolMode,
} from "../helpers/bb-harness.js";
import {
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const PICTURE_MAX_BYTES = 3_538_944;
const MODES = ["direct", "code-only"] as const;

interface SeenPicture {
  role: string;
  mimeType: string;
  bytes: number;
  sha256: string;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number],
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      rows.set(paint(x, y), row + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function flat(width: number, height: number): Buffer {
  return png(width, height, (x) =>
    x < width / 2 ? [250, 250, 250] : [20, 90, 200],
  );
}

function noisy(width: number, height: number): Buffer {
  let seed = 5;
  const noise = () =>
    ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 16) % 64;
  return png(width, height, (x, y) =>
    y % 20 < 3 && x % 9 < 6
      ? [20, 20, 30]
      : [180 + noise(), 160 + noise(), 140 + noise()],
  );
}

function gif(size: number, seed: number): Buffer {
  const bytes = randomBytes(size);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 100, 0, 80, 0, seed], 0);
  return bytes;
}

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("bb harness reads a picture on a machine", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let directory: string;
  let daemonData: string;
  let machine: Machine;

  beforeEach(async () => {
    await loadHostHandlers();
    setSeam({});
    directory = await mkdtemp(join(tmpdir(), "bb-harness-read-pictures-"));
    daemonData = join(directory, "daemon");
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    machine.stop();
    await stopListening();
    await harness.cleanup();
    await rm(directory, { recursive: true, force: true });
  });

  async function setUp(mode: ToolMode, seam: TestSeam = {}): Promise<void> {
    setSeam(seam);
    await installBbHarness(harness, mode);
    machine = connectMachine(harness, "bee", { dataDir: daemonData });
  }

  async function file(name: string, bytes: Uint8Array): Promise<string> {
    const path = join(directory, name);
    await writeFile(path, bytes);
    return path;
  }

  function reading(mode: ToolMode, paths: string[], returned = "read"): string {
    if (mode === "direct") {
      return paths
        .map((path) => toolLine("read", { machine: "bee", path }))
        .join("\n");
    }
    return scriptLine(
      [
        `const read = [];`,
        ...paths.map(
          (path) =>
            `read.push(await tools.read({ machine: "bee", path: ${JSON.stringify(path)} }));`,
        ),
        `return ${returned};`,
      ].join("\n"),
    );
  }

  async function ask(
    prompt: string,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
      extra,
    );
    await turns(thread.id, 1);
    return thread.id;
  }

  async function turns(threadId: string, count: number): Promise<void> {
    await waitFor(
      `${count} finished turns`,
      () => completedTurns(harness, threadId).length >= count,
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
  }

  function seen(threadId: string): { pictures: SeenPicture[]; said: string } {
    const answer = lastAnswer(harness, threadId);
    const match = /^pictures: (.*)\n\nThe tool returned:\n\n([\s\S]*)$/u.exec(
      answer,
    );
    expect(match, answer.slice(0, 400)).not.toBeNull();
    return {
      pictures: JSON.parse(match?.[1] ?? "[]") as SeenPicture[],
      said: match?.[2] ?? "",
    };
  }

  function readRows(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId)).filter(
      (item) => item.type === "fileRead",
    );
  }

  async function shownToPerson(threadId: string): Promise<
    {
      path: string;
      parentToolCallId: string | undefined;
      sha256: string;
      contentType: string | null;
    }[]
  > {
    const { projectId } = await getThread(harness, threadId);
    const rows = completedItems(harness, threadId).filter(
      (item) => item.type === "imageView",
    );
    return Promise.all(
      rows.map(async (row) => {
        const path = String(row.path);
        const response = await harness.app.request(
          `/api/v1/projects/${projectId}/attachments/content?path=${encodeURIComponent(path)}`,
        );
        expect(response.status).toBe(200);
        return {
          path,
          parentToolCallId: row.parentToolCallId,
          sha256: sha(new Uint8Array(await response.arrayBuffer())),
          contentType: response.headers.get("content-type"),
        };
      }),
    );
  }

  function expectNoPictureBytesStored(threadId: string, data: string): void {
    const at = Math.floor(data.length / 3);
    const piece = data.slice(at, at + 60);
    expect(piece).toHaveLength(60);
    const rows = JSON.stringify(storedRows(harness, threadId));
    expect(rows).not.toContain(piece);
  }

  for (const mode of MODES) {
    it(`R1 ${mode}: a small picture reaches the model byte for byte, as a picture told by its bytes and not its name, and its row holds no picture data`, async () => {
      await setUp(mode, FAST_ECHO);
      const bytes = flat(64, 48);
      const path = await file("shot.txt", bytes);
      const threadId = await ask(`${reading(mode, [path])}\n/pictures`);

      const { pictures, said } = seen(threadId);
      expect(pictures).toEqual([
        {
          role: "toolResult",
          type: "image",
          mimeType: "image/png",
          bytes: bytes.length,
          sha256: sha(bytes),
        },
      ]);
      expect(said).toContain(`Read image file ${path} on bee [image/png].`);
      expect(said).not.toContain("Resized");
      expect(machine.inputs.filter((input) => input.method === "read")).toEqual(
        [
          {
            method: "read",
            input: {
              path,
              picture: {
                maxEdge: 1568,
                maxPixels: 1_150_000,
                maxBytes: PICTURE_MAX_BYTES,
              },
            },
          },
        ],
      );
      const [row] = readRows(threadId);
      expect(row).toMatchObject({ type: "fileRead", path: `bee:${path}` });
      expect(row?.status).toBe("completed");
      const [picture, ...more] = await shownToPerson(threadId);
      expect(more).toEqual([]);
      expect(picture).toEqual({
        path: expect.stringMatching(/^agent\/[0-9a-f]{32}\/shot\.png$/u),
        parentToolCallId: undefined,
        sha256: sha(bytes),
        contentType: "image/png",
      });
      const items = completedItems(harness, threadId).map((item) => item.type);
      expect(items.indexOf("imageView")).toBeGreaterThan(
        items.indexOf(mode === "direct" ? "fileRead" : "toolCall"),
      );
      expectNoPictureBytesStored(
        threadId,
        Buffer.from(bytes).toString("base64"),
      );
      if (mode === "code-only") {
        const script = scriptRow(completedItems(harness, threadId));
        const result = String(script?.result);
        expect(result).toContain('"picture":{"mimeType":"image/png"');
        expect(result).toContain('"shown":true');
        expect(result).toContain(
          "The picture is shown to the model after the script's output",
        );
        expect(row?.parentToolCallId).toBe(script?.id);
      }
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    }, 60_000);

    it(`R2 ${mode}: a large picture arrives within the limits, made smaller on the machine, with a note`, async () => {
      await setUp(mode, FAST_ECHO);
      const bytes = noisy(2400, 1800);
      expect(bytes.length).toBeGreaterThan(PICTURE_MAX_BYTES);
      const path = await file("large.png", bytes);
      const threadId = await ask(`${reading(mode, [path])}\n/pictures`);

      const { pictures, said } = seen(threadId);
      expect(pictures).toHaveLength(1);
      expect(pictures[0]).toMatchObject({
        role: "toolResult",
        mimeType: "image/jpeg",
      });
      expect(pictures[0]?.bytes).toBeLessThanOrEqual(PICTURE_MAX_BYTES);
      expect(said).toContain(
        `Read image file ${path} on bee [image/jpeg]. Converted from image/png to image/jpeg. Resized from 2400x1800 to 1238x928. Multiply coordinates by 1.94 to map them to the original.`,
      );
    }, 60_000);

    it(`R3 ${mode}: a model that cannot see pictures is told in words, and no picture is sent`, async () => {
      await setUp(mode, FAST_ECHO);
      const bytes = flat(64, 48);
      const path = await file("shot.png", bytes);
      const threadId = await ask(`${reading(mode, [path])}\n/pictures`, {
        model: "echo-text",
      });

      const { pictures, said } = seen(threadId);
      expect(pictures).toEqual([]);
      const shownPath =
        mode === "direct" ? path : JSON.stringify(path).slice(1, -1);
      expect(said).toContain(
        `${shownPath} on bee is a picture (image/png, 64x48, ${bytes.length} bytes). Echo (text only) cannot see pictures, so it is not shown.`,
      );
      expect(
        machine.inputs.find((input) => input.method === "read")?.input,
      ).toEqual({ path, picture: null });
      expect(await shownToPerson(threadId)).toEqual([]);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    }, 60_000);
  }

  it("R4 direct: a conversation of read pictures sends its newest within the request rule, and says where older ones were left out", async () => {
    await setUp("direct", FAST_ECHO);
    const bytes = [gif(3_400_000, 1), gif(3_400_000, 2), gif(3_400_000, 3)];
    const paths = await Promise.all(
      bytes.map((picture, index) => file(`shot-${index + 1}.gif`, picture)),
    );
    const threadId = await ask(`${reading("direct", [paths[0] ?? ""])}`);
    await send(
      harness,
      threadId,
      `${reading("direct", [paths[1] ?? ""])}\n/pictures`,
    );
    await turns(threadId, 2);
    expect(seen(threadId).pictures.map((picture) => picture.sha256)).toEqual(
      bytes.slice(0, 2).map(sha),
    );

    await send(
      harness,
      threadId,
      `${reading("direct", [paths[2] ?? ""])}\n/pictures`,
    );
    await turns(threadId, 3);
    expect(seen(threadId).pictures.map((picture) => picture.sha256)).toEqual([
      sha(bytes[2] ?? new Uint8Array()),
    ]);
    expect(await timelineText(harness, threadId)).not.toContain(
      Buffer.from(bytes[2] ?? new Uint8Array())
        .toString("base64")
        .slice(100, 300),
    );
  }, 120_000);

  it("R4 code-only: a script shows at most eight pictures, and the request rule bounds what it read", async () => {
    await setUp("code-only", FAST_ECHO);
    const small = Array.from({ length: 10 }, (_, index) =>
      png(16 + index, 16, () => [index * 20, 40, 90]),
    );
    const paths = await Promise.all(
      small.map((picture, index) => file(`small-${index + 1}.png`, picture)),
    );
    const threadId = await ask(
      `${reading("code-only", paths, "read.length")}\n/pictures`,
    );
    const { pictures, said } = seen(threadId);
    expect(pictures.map((picture) => picture.sha256)).toEqual(
      small.slice(0, 8).map(sha),
    );
    expect(said).toContain(
      "2 more pictures read by the script are not shown: a script shows at most 8. Read them in another script.",
    );
    const shown = await shownToPerson(threadId);
    expect(shown.map((picture) => picture.sha256)).toEqual(
      small.slice(0, 8).map(sha),
    );
    expect(shown.map((picture) => picture.path.split("/").at(-1))).toEqual(
      small.slice(0, 8).map((_, index) => `small-${index + 1}.png`),
    );

    const large = [gif(3_400_000, 4), gif(3_400_000, 5), gif(3_400_000, 6)];
    const largePaths = await Promise.all(
      large.map((picture, index) => file(`large-${index + 1}.gif`, picture)),
    );
    await send(
      harness,
      threadId,
      `${reading("code-only", largePaths, "read.length")}\n/pictures`,
    );
    await turns(threadId, 2);
    expect(seen(threadId).pictures.map((picture) => picture.sha256)).toEqual([
      sha(large[2] ?? new Uint8Array()),
    ]);
  }, 120_000);

  it("R6: a picture a script shows with image() reaches the person as well as the model, before those it read", async () => {
    await setUp("code-only", FAST_ECHO);
    const drawn = flat(40, 30);
    const read = png(24, 24, () => [200, 30, 30]);
    const path = await file("read.png", read);
    const threadId = await ask(
      `${scriptLine(
        [
          `image({ type: "image", data: ${JSON.stringify(Buffer.from(drawn).toString("base64"))}, mimeType: "image/png" });`,
          `await tools.read({ machine: "bee", path: ${JSON.stringify(path)} });`,
          `return "shown";`,
        ].join("\n"),
      )}\n/pictures`,
    );
    expect(seen(threadId).pictures.map((picture) => picture.sha256)).toEqual([
      sha(drawn),
      sha(read),
    ]);
    const shown = await shownToPerson(threadId);
    expect(
      shown.map((picture) => [picture.path.split("/").at(-1), picture.sha256]),
    ).toEqual([
      ["picture-1.png", sha(drawn)],
      ["read.png", sha(read)],
    ]);
  }, 60_000);

  for (const kind of ["a clean stop", "a crash"] as const) {
    it(`R5: ${kind} in the middle of a script that read a picture: the picture is not read again, and reaches the model once`, async () => {
      await setUp("code-only");
      const bytes = flat(80, 60);
      const path = await file("shot.png", bytes);
      const notes = await file("notes.txt", Buffer.from("after the picture\n"));
      const code = [
        `const shot = await tools.read({ machine: "bee", path: ${JSON.stringify(path)} });`,
        `let spun = 0;`,
        `for (let i = 0; i < 60000000; i++) { spun += i % 7; }`,
        `const after = await tools.read({ machine: "bee", path: ${JSON.stringify(notes)} });`,
        `return { shot: shot.picture, after: after.content, spun };`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        `${scriptLine(code)}\n/pictures`,
      );
      await waitFor(
        "the picture's row to end",
        () => readRows(thread.id).length > 0,
        SLOW,
      );
      const first = machine;
      setSeam({ crashOnClose: kind === "a crash" });
      await stopListening();
      await harness.shutdown();
      first.stop();
      expect(
        first.inputs.filter((input) => input.method === "read"),
      ).toHaveLength(1);

      setSeam({});
      const before = harness;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      machine = connectMachine(harness, "bee", {
        id: first.hostId,
        dataDir: daemonData,
      });
      await harness.pluginService.reload();
      expect(await getThread(harness, thread.id)).toMatchObject({
        status: "active",
      });
      await waitForStatus(harness, thread.id, "idle", SLOW);

      expect(
        machine.inputs
          .filter((input) => input.method === "read")
          .map((input) => (input.input as { path: string }).path),
      ).toEqual([notes]);
      const { pictures, said } = seen(thread.id);
      expect(pictures).toEqual([
        {
          role: "toolResult",
          type: "image",
          mimeType: "image/png",
          bytes: bytes.length,
          sha256: sha(bytes),
        },
      ]);
      expect(said).toContain('"after":"after the picture\\n"');
      expect(
        (await shownToPerson(thread.id)).map((picture) => picture.sha256),
      ).toEqual([sha(bytes)]);
      const opened = startedItems(harness, thread.id).map((item) => item.id);
      const closed = completedItems(harness, thread.id).map((item) => item.id);
      expect(new Set(opened).size).toBe(opened.length);
      expect([...closed].sort()).toEqual([...opened].sort());
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 120_000);
  }
});
