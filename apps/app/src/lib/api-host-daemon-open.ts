import type { OpenInTargetRequest } from "@bb/host-daemon-contract/local";
import { z } from "zod";
import { getHostDaemonClient } from "./api-host-daemon";

const openInTargetErrorResponseSchema = z.object({
  code: z.string().min(1).optional(),
  message: z.string().min(1),
});

export class OpenInTargetError extends Error {
  readonly code: string | null;

  constructor(options: { code: string | null; message: string }) {
    super(options.message);
    this.name = "OpenInTargetError";
    this.code = options.code;
  }
}

export async function openInTarget(
  port: number,
  request: OpenInTargetRequest,
): Promise<void> {
  const daemon = getHostDaemonClient(port);
  const res = await daemon["open-in-target"].$post({
    json: request,
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).trim();
    throw readOpenInTargetError(text, Number(res.status));
  }
}

function readOpenInTargetError(text: string, status: number) {
  if (text === "") {
    return new OpenInTargetError({
      code: null,
      message: `Failed to open target: HTTP ${status}`,
    });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new OpenInTargetError({ code: null, message: text });
  }
  const parsed = openInTargetErrorResponseSchema.safeParse(body);
  return new OpenInTargetError(
    parsed.success
      ? { code: parsed.data.code ?? null, message: parsed.data.message }
      : { code: null, message: text },
  );
}
