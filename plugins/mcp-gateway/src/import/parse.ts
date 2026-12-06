import { z } from "zod";
import { headersSchema, newConnectionSchema } from "../connections.js";
import type { FoundServer, ImportSource } from "./contract.js";

type Definition = Pick<
  FoundServer,
  "transport" | "url" | "command" | "headerNames" | "reason"
>;
export interface ParsedFile {
  entries: (Definition & { source: ImportSource; name: string })[];
  malformed: boolean;
}

export const servers = z.record(z.string(), z.unknown()).optional();
export const headerNames = z
  .record(z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u), z.string())
  .transform(Object.keys)
  .default([]);

export function table(
  source: ImportSource,
  values: z.output<typeof servers>,
  parse: (value: unknown) => Definition | null,
): ParsedFile {
  const result: ParsedFile = { entries: [], malformed: false };
  for (const [name, value] of Object.entries(values ?? {})) {
    try {
      newConnectionSchema.shape.name.regex(/^[^\p{Cc}]+$/u).parse(name);
      const entry = parse(value);
      if (entry !== null) result.entries.push({ ...entry, source, name });
    } catch {
      result.malformed = true;
    }
  }
  return result;
}

export function local(executable: unknown): Definition {
  const command = z.string().min(1).parse(executable);
  return {
    transport: "stdio",
    url: null,
    command: /^(?:[A-Za-z]:[\\/])?[\w./\\@+-]+$/u.test(command)
      ? command
      : null,
    headerNames: [],
    reason: "Local commands come in a later version (phase 2).",
  };
}

export function remote(
  address: unknown,
  transport: "http" | "sse",
  names: string[],
  helper = false,
): Definition {
  const raw = z.string().parse(address);
  const url = URL.parse(raw);
  const headers = [
    ...new Map(names.map((name) => [name.toLowerCase(), name])).values(),
  ].sort();
  const safeHeaders = headersSchema.safeParse(
    Object.fromEntries(headers.map((name) => [name, ""])),
  );
  let reason: string | null = null;
  if (
    !url ||
    /\p{Cc}/u.test(raw) ||
    !/^https?:\/\//iu.test(raw) ||
    !["http:", "https:"].includes(url.protocol)
  ) {
    reason = "Not a complete HTTP or HTTPS address.";
  } else if (
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((key) =>
      /token|key|secret|auth|passw|credential|signature|bearer|session|cookie|^pwd$|^jwt$|^sig$|^code$/iu.test(
        key,
      ),
    )
  ) {
    reason =
      "The address may contain credentials. Add a clean address instead.";
  } else if (/[{}$]/u.test(raw)) {
    reason = "Add a literal address without substitutions.";
  }
  return {
    transport,
    url: reason === null ? raw : null,
    command: null,
    headerNames: headers,
    reason:
      reason ??
      (transport === "sse"
        ? "Legacy HTTP+SSE is not supported."
        : helper
          ? "Headers supplied by a command cannot be imported."
          : !safeHeaders.success
            ? "The gateway cannot set these headers."
            : null),
  };
}
