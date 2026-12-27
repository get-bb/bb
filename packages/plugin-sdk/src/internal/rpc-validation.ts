import type {
  PluginRpcError,
  PluginRpcValidationIssue,
  StandardSchemaV1,
  StandardSchemaV1Issue,
  StandardSchemaV1Result,
} from "../rpc-contract.js";

function normalizeRpcIssuePath(
  path: StandardSchemaV1Issue["path"],
): Array<string | number> | undefined {
  if (path === undefined) return undefined;
  const segments = Array.isArray(path) ? path : [path];
  const normalized = segments.map((segment) => {
    const key =
      typeof segment === "object" && segment !== null
        ? Reflect.get(segment, "key")
        : segment;
    return typeof key === "number" ? key : String(key);
  });
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeRpcIssues(
  issues: readonly StandardSchemaV1Issue[],
): PluginRpcValidationIssue[] {
  return issues.map((issue) => {
    const path = normalizeRpcIssuePath(issue.path);
    return {
      message: issue.message,
      ...(path !== undefined ? { path } : {}),
    };
  });
}

/** The message, with the first field that failed. */
export function describeRpcError({ message, issues }: PluginRpcError): string {
  const first = issues?.[0];
  if (!first || message.includes(first.message)) return message;
  const where = first.path?.length ? `${first.path.join(".")}: ` : "";
  return `${message}: ${where}${first.message}`;
}

export async function validateRpcValue(
  schema: StandardSchemaV1,
  value: unknown,
  phase: "input" | "output",
  fail: (error: PluginRpcError) => never,
): Promise<unknown> {
  let result: StandardSchemaV1Result<unknown>;
  try {
    result = await schema["~standard"].validate(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail({
      code: phase === "input" ? "invalid_input" : "invalid_output",
      message: `rpc ${phase} validator failed: ${detail}`,
      issues: [{ message: detail }],
    });
  }
  if (result.issues !== undefined) {
    return fail({
      code: phase === "input" ? "invalid_input" : "invalid_output",
      message: `rpc ${phase} validation failed`,
      issues: normalizeRpcIssues(result.issues),
    });
  }
  return result.value;
}
