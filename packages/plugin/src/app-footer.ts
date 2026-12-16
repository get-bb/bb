import * as v from "valibot";
import { defineService, local, slot } from "./contract.js";

export interface FooterAction {
  id: string;
  label: string;
  icon: string;
  run(context: { openPluginDetails(): void }): void | Promise<void>;
}
export interface DisclosureProps {
  dismiss(): void;
}
export type FooterCommand = "open" | "close" | "toggle";
const text = v.pipe(v.string(), v.nonEmpty());
const panel = v.strictObject({ label: text, icon: text });

export const SidebarFooter = defineService(
  "plugin/footer",
  {
    register: local<(action: FooterAction) => void>(),
    disclosure: Object.freeze({ ...slot<DisclosureProps>(), options: panel }),
    control: local<(id: string, command: FooterCommand) => void>(),
  },
  { on: "app" },
);
export function readDisclosure(value: unknown) {
  return Object.freeze(v.parse(panel, value));
}
