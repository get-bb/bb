import { z } from "zod";
import { approval, emoji, type Approval, type Attachments } from "../contract";

const text = z.string().nullish().catch(null);
const badges = z
  .array(z.object({ emoji: z.string() }))
  .nullish()
  .catch(null);
const image = z.object({ url: z.string().min(1), alt: text });
const base = z.object({
  id: z.string().min(1).max(200),
  kind: z.string(),
  timestampMs: z.number().nullish().catch(null),
  reactions: badges,
});
const chat = base.extend({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  isStreaming: z.boolean().nullish(),
  clientNonce: text,
  fromAgent: z.unknown().optional(),
  suppressed: z.unknown().optional(),
  images: z.array(image).nullish().catch(null),
  attachments: z
    .array(z.object({ url: z.string().min(1) }))
    .nullish()
    .catch(null),
});
const upload = base.extend({
  file_path: z.string().min(1),
  file_name: text,
  secondaryText: text,
  clientNonce: text,
});
const sent = base.extend({
  streaming: z.boolean().nullish(),
  respondedValue: text,
  widgetDismissed: z.boolean().nullish().catch(null),
  widgetSkipped: z.boolean().nullish().catch(null),
  message: z.looseObject({ type: z.string() }),
});
const sentText = z.object({
  content: z.string(),
  images: z.array(image).nullish().catch(null),
});
const sentFile = z.object({
  url: z.string().min(1),
  file_name: text,
  alt: text,
});
const widget = z.looseObject({
  prompt: text,
  title: text,
  question: text,
  helpText: text,
  multiSelect: z.boolean().nullish(),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(500),
        value: text,
        description: text,
      }),
    )
    .max(50),
});
const request = z.object({
  requestId: z.string().min(1),
  surface: text,
  summary: z.string().trim().min(1),
  summaryCopy: z.object({ kind: z.string() }).nullish(),
  reason: text,
  cautionNote: text,
  command: text,
  fullRequest: text,
  status: z.string(),
  toolSetting: z
    .object({ serverName: z.string(), toolName: z.string() })
    .nullish()
    .catch(null),
});
const plainRequests = ["shell", "mcp", "sensitive_action"];
const maxRequest = 50_000;
const cautions: Record<string, string> = {
  cant_undo: "This can’t be undone",
  security_settings: "This changes sign-in or security settings",
  shares_data: "This shares your data outside this chat",
};
const titled = z.looseObject({ title: text, text: text, body: text });

const raster = /\.(?:png|jpe?g|gif|webp|avif)$/i;
export type Message = {
  id: string;
  mine: boolean;
  text: string;
  at: number;
  nonce: string | null;
  reactions: string[];
  attachments: Attachments | null;
  paths: string[];
  values: string[];
};

function fileName(path: string, fallback?: string | null) {
  const last = path.split(/[?#]/)[0].split("/").at(-1);
  return (fallback?.trim() || last || "Attachment").slice(0, 255);
}
function build(
  entry: z.infer<typeof base>,
  mine: boolean,
  body: string,
  files: { path: string; name?: string | null; preview?: boolean }[],
  extra: {
    nonce?: string | null;
    picker?: Attachments["picker"];
    approval?: Approval;
    values?: string[];
  } = {},
): Message | null {
  const caption = body.trim();
  const names = files.map((f, i) => ({
    id: String(i),
    name: fileName(f.path, f.name),
    preview: f.preview ?? raster.test(f.path.split(/[?#]/)[0]),
  }));
  const shown =
    [
      caption,
      extra.approval && "Approval needed: " + extra.approval.summary,
      ...(extra.picker?.options.map((o) => "- " + o.label) ?? []),
    ]
      .filter(Boolean)
      .join("\n") || names.map((f) => f.name).join("\n");
  if (!shown) return null;
  return {
    id: entry.id,
    mine,
    text: shown,
    at: entry.timestampMs ?? 0,
    nonce: extra.nonce ?? null,
    reactions: [
      ...new Set(
        (entry.reactions ?? []).flatMap((r) => {
          const parsed = emoji.safeParse(r.emoji);
          return parsed.success ? [parsed.data] : [];
        }),
      ),
    ].slice(0, 8),
    attachments:
      names.length || extra.picker || extra.approval
        ? {
            messageId: entry.id,
            caption,
            files: names,
            ...(extra.picker ? { picker: extra.picker } : {}),
            ...(extra.approval ? { approval: extra.approval } : {}),
          }
        : null,
    paths: files.map((f) => f.path),
    values: extra.values ?? [],
  };
}

const sensitive = [
  "order",
  "flightChange",
  "flightCancel",
  "mcp",
  "memoryImport",
];

function readWidget(entry: z.infer<typeof sent>) {
  const parsed = widget.safeParse(entry.message.widget);
  if (!parsed.success) return null;
  const w = parsed.data;
  const body = [w.title, w.prompt ?? w.question, w.helpText]
    .filter(Boolean)
    .join("\n\n");
  if (
    !w.options.length ||
    w.multiSelect ||
    sensitive.some((key) => w[key] != null)
  )
    return build(
      entry,
      false,
      [body, "_Answer this request in Grok Bot._"].filter(Boolean).join("\n\n"),
      [],
    );
  const values = w.options.map((o) => o.value ?? o.label);
  const answered = entry.respondedValue ?? null;
  const index = answered === null ? -1 : values.indexOf(answered);
  return build(entry, false, body, [], {
    values,
    picker: {
      options: w.options.map((o) => ({
        label: o.label,
        detail: o.description?.slice(0, 1000) || null,
      })),
      answer: index < 0 ? answered : w.options[index].label,
      open: answered === null && !entry.widgetDismissed && !entry.widgetSkipped,
    },
  });
}

function sourceName(r: z.infer<typeof request>) {
  if (r.toolSetting)
    return r.toolSetting.serverName + " · " + r.toolSetting.toolName;
  if (r.surface === "host_shell") return "Terminal on your computer";
  if (r.surface === "box_shell") return "Terminal on the bot’s computer";
  return r.surface === "computer" ? "Computer use" : "Grok Bot";
}
function readApproval(entry: z.infer<typeof sent>) {
  const parsed = request.safeParse(entry.message.approval);
  if (!parsed.success) return null;
  const r = parsed.data;
  const full = r.fullRequest?.trim() || r.command?.trim();
  if (
    !full ||
    full.length > maxRequest ||
    (r.summaryCopy && !plainRequests.includes(r.summaryCopy.kind))
  )
    return build(
      entry,
      false,
      r.summary + "\n\n_Answer this approval in Grok Bot._",
      [],
    );
  return build(entry, false, "", [], {
    values: [r.requestId],
    approval: {
      source: sourceName(r),
      summary: r.summary,
      reason: r.reason?.trim() || null,
      caution: r.cautionNote
        ? (cautions[r.cautionNote] ?? "Check this request carefully")
        : null,
      request: full,
      status: approval.shape.status.catch(null).parse(r.status),
    },
  });
}

export function readEntry(input: unknown): Message | "wait" | null {
  const head = base.safeParse(input);
  if (!head.success) return null;
  switch (head.data.kind) {
    case "message": {
      const parsed = chat.safeParse(input);
      if (!parsed.success) return null;
      const m = parsed.data;
      if (m.isStreaming) return "wait";
      if (m.fromAgent != null || m.suppressed != null) return null;
      return build(
        m,
        m.role === "user",
        m.content,
        [
          ...(m.images ?? []).map((i) => ({
            path: i.url,
            name: i.alt,
            preview: true,
          })),
          ...(m.attachments ?? []).map((a) => ({ path: a.url })),
        ],
        { nonce: m.clientNonce },
      );
    }
    case "user-attachment": {
      const parsed = upload.safeParse(input);
      if (!parsed.success) return null;
      const m = parsed.data;
      return build(
        m,
        true,
        m.secondaryText ?? "",
        [{ path: m.file_path, name: m.file_name }],
        { nonce: m.clientNonce },
      );
    }
    case "send-message": {
      const parsed = sent.safeParse(input);
      if (!parsed.success) return null;
      const m = parsed.data;
      if (m.streaming) return "wait";
      if (m.message.type === "text") {
        const body = sentText.safeParse(m.message);
        return body.success
          ? build(
              m,
              false,
              body.data.content,
              (body.data.images ?? []).map((i) => ({
                path: i.url,
                name: i.alt,
                preview: true,
              })),
            )
          : null;
      }
      if (m.message.type === "attachment") {
        const file = sentFile.safeParse(m.message);
        return file.success
          ? build(m, false, "", [
              {
                path: file.data.url,
                name: file.data.file_name ?? file.data.alt,
              },
            ])
          : null;
      }
      if (m.message.type === "widget") return readWidget(m);
      if (m.message.type === "auto-review-approval") {
        const asked = readApproval(m);
        if (asked) return asked;
      }
      const card = titled.safeParse(m.message).data;
      return build(
        m,
        false,
        [
          card?.title,
          card?.text ?? card?.body,
          "_Open this " +
            m.message.type.replaceAll("-", " ") +
            " in Grok Bot._",
        ]
          .filter(Boolean)
          .join("\n\n"),
        [],
      );
    }
    case "notice": {
      const parsed = base.extend({ text: z.string() }).safeParse(input);
      return parsed.success
        ? build(parsed.data, false, parsed.data.text, [])
        : null;
    }
    default:
      return null;
  }
}
