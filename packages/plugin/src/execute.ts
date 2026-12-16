import type { Member } from "./contract.js";
import { validate } from "./schema.js";

type Operation = Extract<
  Member,
  { kind: "state" | "method" | "event" | "hook" }
>;
export async function validateArguments(
  member: Operation,
  args: readonly unknown[],
) {
  const id = "id" in member ? member.id : undefined;
  if (args.length !== Number(Boolean(id)) + Number(Boolean(member.input)))
    throw Error("Unexpected number of service arguments");
  const input: unknown[] = [];
  if (id) {
    const value = await validate(id, args[0], "Invalid service ID");
    if (typeof value !== "string" || !value || value !== args[0])
      throw Error("Expected an unchanged string ID");
    input.push(value);
  }
  if (member.input)
    input.push(
      await validate(member.input, args[input.length], "Invalid service input"),
    );
  return input;
}

export async function execute(
  member: Operation,
  args: readonly unknown[],
  call: (...args: unknown[]) => unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const input = await validateArguments(member, args);
  signal.throwIfAborted();
  const value = await call(...input);
  signal.throwIfAborted();
  if (member.kind === "event") return;
  const output = await validate(member.output, value, "Invalid service output");
  signal.throwIfAborted();
  return output;
}
