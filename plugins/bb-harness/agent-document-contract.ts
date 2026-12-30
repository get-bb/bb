import { z } from "zod";

export interface AgentDocument<T> {
  readonly name: string;
  readonly schema: { parse(input: unknown): T };
  readonly initial: () => T;
}

export const agentDocumentName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

export function defineAgentDocument<S extends z.ZodObject>(definition: {
  name: string;
  schema: S;
  initial: () => z.output<S>;
}): AgentDocument<z.output<S>> {
  const { name, schema, initial } = definition;
  return Object.freeze({
    name: agentDocumentName.parse(name),
    schema: { parse: (input: unknown): z.output<S> => schema.parse(input) },
    initial,
  });
}

export interface AgentDocuments {
  read<T>(doc: AgentDocument<T>): Promise<T>;
  update<T>(
    doc: AgentDocument<T>,
    change: (current: NoInfer<T>) => NoInfer<T>,
  ): Promise<T>;
}
