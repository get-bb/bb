import type { z } from "zod";

export function remembered<Schema extends z.ZodType>(
  name: string,
  schema: Schema,
) {
  const key = `bb--settings:${name}`;
  return {
    read(): z.infer<Schema> | undefined {
      try {
        const saved = localStorage.getItem(key);
        return saved === null
          ? undefined
          : schema.safeParse(JSON.parse(saved)).data;
      } catch {
        return undefined;
      }
    },
    write(value: z.infer<Schema>): void {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        return;
      }
    },
  };
}
