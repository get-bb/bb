import * as v from "valibot";
import { defineService, slot } from "./contract.js";

const label = v.pipe(v.string(), v.nonEmpty());
const home = v.strictObject({ title: label });
const ordered = v.strictObject({ order: v.optional(v.number()) });
const grouped = v.strictObject({ group: label, order: v.optional(v.number()) });
const placement = v.strictObject({
  placement: v.optional(v.picklist(["above", "actionRow"])),
});

export interface ThreadPosition {
  threadId: string;
  projectId: string;
  environmentId: string | null;
}
export interface RailPosition extends ThreadPosition {
  visible: boolean;
}
export type MessageLabel = {
  id: string;
  threadId: string;
  messageSeq: number;
  createdAt: number;
  turnId: string | null;
} & (
  | { role: "user"; initiator: "user" | "agent" | "system" }
  | { role: "assistant" }
);

function group() {
  return Object.freeze({ ...slot<ThreadPosition>(), options: grouped });
}

export type ArtworkProps = { className?: string };
export const AppIcons = defineService(
  "plugin/icons",
  { glyph: slot<ArtworkProps>() },
  { on: "app" },
);
export const ProviderIcons = defineService(
  "plugin/provider-icons",
  {
    agentIcon: slot<ArtworkProps>(),
    machineIcon: slot<ArtworkProps>(),
    environmentIcon: slot<ArtworkProps>(),
  },
  { on: "app" },
);
export const HomeView = defineService(
  "plugin/home",
  {
    homeSection: Object.freeze({
      ...slot<{ projectId: string | null }>(),
      options: home,
    }),
  },
  { on: "app" },
);
export const AppOverlays = defineService(
  "plugin/overlays",
  {
    overlay: slot<Record<string, never>>(),
  },
  { on: "app" },
);
export const ThreadDetails = defineService(
  "threads/details",
  {
    infoRow: group(),
    infoSection: group(),
    cardRow: group(),
    cardSection: group(),
    headerRow: Object.freeze({ ...slot<ThreadPosition>(), options: ordered }),
    headerTitle: slot<ThreadPosition>(),
    rail: Object.freeze({ ...slot<RailPosition>(), options: ordered }),
    railOutline: slot<RailPosition>(),
  },
  { on: "app" },
);
export const MessageLabels = defineService(
  "threads/message-labels",
  {
    messageLabel: Object.freeze({
      ...slot<{ message: MessageLabel }>(),
      options: placement,
    }),
  },
  { on: "app" },
);

export function readHome(value: unknown) {
  return Object.freeze(v.parse(home, value));
}
function finite<T extends { order?: number }>(options: T) {
  if (options.order !== undefined && !Number.isFinite(options.order))
    throw Error("Expected a finite order");
  return Object.freeze(options);
}
export function readGroup(value: unknown) {
  return finite(v.parse(grouped, value));
}
export function readOrder(value: unknown) {
  return finite(v.parse(ordered, value));
}
export function readPlacement(value: unknown) {
  return Object.freeze(v.parse(placement, value));
}
