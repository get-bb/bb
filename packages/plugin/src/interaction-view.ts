import { defineService, slot } from "./contract.js";
import type { Json } from "./schema.js";

export type FormAction = "submit" | "cancel" | "previous" | "next";
type Shortcut = { label: string; ariaKeyshortcuts: string };
export interface FormProps {
  interaction: {
    readonly id: string;
    readonly threadId: string;
    readonly title: string;
    readonly payload: Json;
    readonly createdAt: number;
    readonly expiresAt: number | null;
  };
  density: "default" | "compact";
  promptShownAbove: string | null;
  shortcuts: ReadonlyMap<string, Shortcut>;
  actionShortcuts: ReadonlyMap<FormAction, Shortcut>;
  onChoice(handler: (index: number) => boolean): () => void;
  onAction(handler: (action: FormAction) => boolean): () => void;
  submit(value: Json): Promise<void>;
  cancel(): Promise<void>;
}
export const InteractionView = defineService(
  "interactions/view",
  { form: slot<FormProps>() },
  { on: "app" },
);
