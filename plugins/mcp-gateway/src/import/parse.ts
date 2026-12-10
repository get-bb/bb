import { z } from "zod";
import { headersSchema, newConnectionSchema } from "../connections.js";
import {
  looksLikeCredentialName,
  looksLikeCredentialValue,
} from "../proposal.js";
import {
  ENV_NAME_PATTERN,
  MAX_ARGS,
  MAX_ENV,
  isAbsolutePath,
} from "../stdio/spec.js";
import type { FoundServer, ImportSource } from "./contract.js";

type Definition = Pick<
  FoundServer,
  | "transport"
  | "url"
  | "command"
  | "args"
  | "cwd"
  | "envNames"
  | "headerNames"
  | "reason"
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

const SUBSTITUTION = /\$\{|\$[A-Za-z_]|\{env:/u;
const PLAIN_PROGRAM = /^(?:[A-Za-z]:[\\/])?[\w./\\@+-]+$/u;

function credentialArgument(args: readonly string[]): boolean {
  return args.some((arg, index) => {
    const [flag = "", inline] = arg.split("=", 2);
    if (inline !== undefined && flag.startsWith("-")) {
      return looksLikeCredentialName(flag) || looksLikeCredentialValue(inline);
    }
    const previous = args[index - 1];
    return (
      looksLikeCredentialValue(arg) ||
      (previous !== undefined &&
        previous.startsWith("-") &&
        !arg.startsWith("-") &&
        looksLikeCredentialName(previous))
    );
  });
}

export function local(
  executable: unknown,
  argv: unknown = [],
  environment: unknown = {},
  directory: unknown = null,
): Definition {
  const command = z.string().min(1).parse(executable);
  const args = z.array(z.string()).parse(argv ?? []);
  const envNames = Object.keys(
    z.record(z.string(), z.unknown()).parse(environment ?? {}),
  ).sort();
  const cwd = z
    .string()
    .nullable()
    .parse(directory ?? null);
  const plain = PLAIN_PROGRAM.test(command);
  let reason: string | null = null;
  if (!plain) {
    reason = "The command is not a plain program name or path.";
  } else if (
    [command, ...args, cwd ?? ""].some((part) => SUBSTITUTION.test(part))
  ) {
    reason =
      "It uses substitutions, which bb does not expand. Add it by hand with the values written out.";
  } else if (args.length > MAX_ARGS || envNames.length > MAX_ENV) {
    reason = "It has more arguments or environment variables than bb takes.";
  } else if (envNames.some((name) => !ENV_NAME_PATTERN.test(name))) {
    reason = "It sets an environment variable bb cannot pass by name.";
  } else if (cwd !== null && !isAbsolutePath(cwd)) {
    reason = "Its working directory is not an absolute path.";
  } else if (args.some((arg) => /[\0\r\n]/u.test(arg))) {
    reason = "An argument has a line break in it.";
  } else if (credentialArgument(args)) {
    reason =
      "An argument looks like a key. Add it by hand and pass the key in an environment variable.";
  }
  return {
    transport: "stdio",
    url: null,
    command: plain ? command : null,
    args: reason === null ? args : [],
    cwd: reason === null ? cwd : null,
    envNames: reason === null ? envNames : [],
    headerNames: [],
    reason,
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
    args: [],
    cwd: null,
    envNames: [],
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
