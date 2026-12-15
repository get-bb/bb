import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  messageOf,
  PICTURES_PER_MESSAGE,
  shapeRequest,
} from "./attachments.js";

it("directs the model to inspect stored pictures beyond the inline limit", async () => {
  const sample = new PNG({ width: 4, height: 3 });
  sample.data.fill(255);
  const bytes = PNG.sync.write(sample);
  const files = Array.from({ length: PICTURES_PER_MESSAGE }, (_, i) => ({
    type: "localImage" as const,
    path: `slot-${i}`,
  }));
  const message = await messageOf(
    [
      ...files,
      { type: "localImage", path: "extra" },
      {
        type: "image",
        url: `data:image/png;base64,${bytes.toString("base64")}`,
      },
    ],
    {
      modelName: "Echo",
      sees: true,
      read: async ({ path, length }) => ({
        name: `${path}.png`,
        bytes: bytes.subarray(0, length),
        sizeBytes: bytes.length,
        mimeType: "image/png",
      }),
    },
  );
  const [request] = await shapeRequest(
    [{ role: "user", content: message.content, timestamp: 0 }],
    { sees: true, read: async () => bytes },
  );
  if (!Array.isArray(request?.content)) throw new Error("Missing blocks");
  const pictures = request.content.filter((block) => block.type === "image");
  expect(pictures).toHaveLength(PICTURES_PER_MESSAGE);
  expect(message.warnings).toHaveLength(2);
  const list = request.content.at(-1);
  if (list?.type !== "text") throw new Error("Missing attachment list");
  const lines = list.text.split("\n");
  const inline = lines.find((line) => line.includes("given inline"));
  expect(inline).toContain("not shown");
  expect(inline).not.toContain("save_attachment");
  const extra = lines.find((line) => line.includes("id extra:"));
  expect(extra).toMatch(/not shown.*save_attachment.*`read`/);
});
