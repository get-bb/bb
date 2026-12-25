import { McpGateway } from "../contract.js";

export const ACCESS_CHANGED = `svc.${McpGateway.id}.accessChanged`;
export const SIGN_IN_CHANGED = `svc.${McpGateway.id}.signInChanged`;

export function gatewayMethod(name: keyof typeof McpGateway.members): string {
  return `svc.${McpGateway.id}.${name}`;
}

export function gatewayRpc(
  answers: Partial<
    Record<keyof typeof McpGateway.members, (input: unknown) => unknown>
  >,
): Record<string, (input: unknown) => unknown> {
  return Object.fromEntries(
    Object.entries(answers).map(([name, answer]) => [
      `svc.${McpGateway.id}.${name}`,
      answer,
    ]),
  );
}
