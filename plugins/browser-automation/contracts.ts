import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export { previewDirective } from "./preview-directive.js";
export const idSchema = z.string().min(1).max(160);
export const sessionIdSchema = z.string().uuid();
const chromePortSchema = z.number().int().min(1).max(65535);
export const sessionSchema = z
  .object({
    id: sessionIdSchema,
    threadId: idSchema,
    hostId: idSchema,
    backend: z.enum(["desktop", "local", "chrome"]),
    state: z.enum(["ready", "stopped", "closed"]),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
    tabId: idSchema.optional(),
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;
export const selectionSchema = z.discriminatedUnion("backend", [
  z
    .object({
      backend: z.literal("chrome"),
      hostId: idSchema,
      port: chromePortSchema,
    })
    .strict(),
  z.object({ backend: z.literal("local"), hostId: idSchema }).strict(),
  z
    .object({
      backend: z.literal("desktop"),
      hostId: idSchema,
      instanceId: idSchema,
      tabId: idSchema.optional(),
    })
    .strict(),
]);
export const openSchema = z
  .object({ threadId: idSchema, selection: selectionSchema })
  .strict();
export const ownedSchema = z
  .object({ threadId: idSchema, sessionId: sessionIdSchema })
  .strict();
export const runSchema = ownedSchema.extend({
  script: z.string().min(1).max(128_000),
  timeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
});
export const screenshotSchema = ownedSchema.extend({
  page: z.string().min(1).max(120).default("main"),
});
export const imageSchema = z
  .object({
    path: z.string().min(1),
    mimeType: z.literal("image/jpeg"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();
export const outputSchema = z
  .object({
    text: z.string().max(160_000),
    images: z.array(imageSchema).max(4),
    exitCode: z.number().int(),
  })
  .strict();
export type RunOutput = z.infer<typeof outputSchema>;
export const previewFrameSchema = z
  .object({
    sequence: z.number().int().positive(),
    mimeType: z.literal("image/jpeg"),
    data: z.string().min(1).max(700_000),
    width: z.number().positive(),
    height: z.number().positive(),
    url: z.string().max(2_000),
    title: z.string().max(300),
  })
  .strict();
export type PreviewFrame = z.infer<typeof previewFrameSchema>;
export const previewSizeSchema = z.enum(["thumbnail", "full"]);
export type PreviewSize = z.infer<typeof previewSizeSchema>;
export const previewSchema = ownedSchema.extend({
  afterSequence: z.number().int().nonnegative().default(0),
  size: previewSizeSchema.default("thumbnail"),
});
export const previewOutputSchema = z
  .object({ session: sessionSchema, frame: previewFrameSchema.nullable() })
  .strict();
export type PreviewOutput = z.infer<typeof previewOutputSchema>;
export const listSchema = z.object({ threadId: idSchema }).strict();
export const sessionsSchema = z.array(sessionSchema).max(64);
const watching = { access: { thread: "viewer" } } as const;
const using = { access: { thread: "editor" } } as const;
export const BrowserAutomation = defineService(
  "browser-automation",
  {
    open: method({
      ...using,
      input: openSchema,
      output: sessionSchema,
      alias: "open",
    }),
    list: method({
      ...watching,
      input: listSchema,
      output: sessionsSchema,
      alias: "list",
    }),
    run: method({
      ...using,
      input: runSchema,
      output: outputSchema,
      alias: "run",
    }),
    pages: method({
      ...using,
      input: ownedSchema,
      output: outputSchema,
      alias: "pages",
    }),
    screenshot: method({
      ...using,
      input: screenshotSchema,
      output: outputSchema,
      alias: "screenshot",
    }),
    preview: method({
      ...watching,
      input: previewSchema,
      output: previewOutputSchema,
      alias: "preview",
    }),
    stop: method({
      ...using,
      input: ownedSchema,
      output: sessionSchema,
      alias: "stop",
    }),
    close: method({
      ...using,
      input: ownedSchema,
      output: sessionSchema,
      alias: "close",
    }),
  },
  { version: "1.1" },
);
export const runtimeStateSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("ready"),
      version: z.string(),
      source: z.enum(["release", "developer-artifact"]),
    })
    .strict(),
  z.object({ status: z.literal("installing"), detail: z.string() }).strict(),
]);
export type RuntimeState = z.infer<typeof runtimeStateSchema>;
export const BrowserHost = defineService(
  "browser-automation/host",
  {
    prepare: method({
      input: z.object({}).strict(),
      output: runtimeStateSchema,
    }),
    open: method({
      input: z
        .object({
          sessionId: sessionIdSchema,
          chromePort: chromePortSchema.optional(),
          connectionUrl: z.string().url().optional(),
          expiresAt: z.number().int(),
          idleTimeoutMs: z.number().int().positive(),
        })
        .strict()
        .refine(
          ({ chromePort, connectionUrl }) =>
            chromePort === undefined || connectionUrl === undefined,
          "Select only one browser connection",
        ),
      output: z.null(),
    }),
    run: method({
      input: z
        .object({
          sessionId: sessionIdSchema,
          script: z.string().min(1).max(128_000),
          timeoutMs: z.number().int().min(1000).max(120_000),
        })
        .strict(),
      output: outputSchema,
    }),
    preview: method({
      input: z
        .object({
          sessionId: sessionIdSchema,
          afterSequence: z.number().int().nonnegative(),
          waitMs: z.number().int().min(0).max(10_000),
          size: previewSizeSchema,
        })
        .strict(),
      output: z.object({ frame: previewFrameSchema.nullable() }).strict(),
    }),
    close: method({
      input: z.object({ sessionId: sessionIdSchema }).strict(),
      output: z.null(),
    }),
  },
  { on: "host", version: "1.1" },
);
