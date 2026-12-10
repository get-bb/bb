import { z } from "zod";

export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
export const MAX_ARGS = 256;
export const MAX_ENV = 64;

export function isAbsolutePath(value: string): boolean {
  return (
    value.startsWith("/") ||
    /^[A-Za-z]:[\\/]/u.test(value) ||
    value.startsWith("\\\\")
  );
}

const noControl = (value: string): boolean => !/[\0\r\n]/u.test(value);

export const envNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(ENV_NAME_PATTERN, "use letters, digits and underscores");

export const absolutePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(noControl, "one line, no control characters")
  .refine(isAbsolutePath, "use an absolute path");

export const commandNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine(noControl, "one line, no control characters");

export const argumentSchema = z
  .string()
  .max(8192)
  .refine((value) => !value.includes("\0"), "no NUL characters");

export const envValueSchema = z
  .string()
  .max(32_768)
  .refine((value) => !value.includes("\0"), "no NUL characters");

export const launchSpecSchema = z
  .strictObject({
    hostId: z.string().min(1),
    command: absolutePathSchema,
    args: z.array(argumentSchema).max(MAX_ARGS),
    cwd: absolutePathSchema.nullable(),
    env: z.array(envNameSchema).max(MAX_ENV),
  })
  .superRefine((spec, context) => {
    const seen = new Set<string>();
    for (const name of spec.env) {
      if (seen.has(name)) {
        context.addIssue({
          code: "custom",
          message: `the environment variable ${name} is listed twice`,
        });
      }
      seen.add(name);
    }
  });
export type LaunchSpec = z.infer<typeof launchSpecSchema>;

export function normalizeSpec(spec: LaunchSpec): LaunchSpec {
  return { ...spec, args: [...spec.args], env: [...spec.env].sort() };
}

const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/u;

export function quoteArgument(value: string): string {
  if (value !== "" && SHELL_SAFE.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function commandLine(
  spec: Pick<LaunchSpec, "command" | "args">,
): string {
  return [spec.command, ...spec.args].map(quoteArgument).join(" ");
}

const FETCHERS = new Set(["npx", "bunx", "uvx", "pipx", "dlx"]);

export function launchWarnings(
  spec: Pick<LaunchSpec, "command" | "args">,
): string[] {
  const base = (spec.command.split(/[\\/]/u).pop() ?? "")
    .toLowerCase()
    .replace(/\.(?:cmd|exe|bat)$/u, "");
  const fetcher =
    FETCHERS.has(base) ||
    ((base === "pnpm" || base === "yarn") && spec.args[0] === "dlx");
  if (!fetcher) return [];
  const packageArg = spec.args.find(
    (arg, index) => !arg.startsWith("-") && !(index === 0 && arg === "dlx"),
  );
  const pinned =
    packageArg !== undefined &&
    /^(?:@[^/]+\/)?[^@]+@(?!latest$)[^@]+$/u.test(packageArg);
  return [
    pinned
      ? `${base} downloads ${packageArg} before it runs. The approval covers this command, not the package's code.`
      : `${base} downloads ${packageArg ?? "a package"} before it runs, and the version is not pinned, so it can run different code later. Pin a version (name@1.2.3) to keep it the same.`,
  ];
}

const SHELL_ONLY = new Set([
  "|",
  "&",
  ";",
  "<",
  ">",
  "(",
  ")",
  "`",
  "$",
  "*",
  "?",
  "~",
]);

export function splitCommandLine(
  line: string,
): { ok: true; argv: string[] } | { ok: false; error: string } {
  const argv: string[] = [];
  let current: string | null = null;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? "";
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else if (char === "\\" && quote === '"' && index + 1 < line.length) {
        index += 1;
        current = (current ?? "") + (line[index] ?? "");
      } else {
        current = (current ?? "") + char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current = current ?? "";
    } else if (char === "\\" && index + 1 < line.length) {
      index += 1;
      current = (current ?? "") + (line[index] ?? "");
    } else if (/\s/u.test(char)) {
      if (current !== null) argv.push(current);
      current = null;
    } else if (SHELL_ONLY.has(char)) {
      return {
        ok: false,
        error: `bb runs the command without a shell, so ${char} means nothing here. Quote it if it is part of an argument; put variables in the environment instead.`,
      };
    } else {
      current = (current ?? "") + char;
    }
  }
  if (quote !== null) return { ok: false, error: "A quote is not closed." };
  if (current !== null) argv.push(current);
  if (argv.length === 0) return { ok: false, error: "Enter a command." };
  return { ok: true, argv };
}
