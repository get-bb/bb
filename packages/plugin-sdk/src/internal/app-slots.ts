import type { ComponentType } from "react";
import type { AppContext, AppOutlet } from "../next-app.js";
import {
  requireSlotId,
  requireComponent,
  requireUniqueId,
} from "./composer-customization-validation.js";

export interface AppSlotDeclaration {
  kind: "outlet";
  id: string;
  mode: "single" | "list";
  token: symbol;
}

export type CollectedAppSlot =
  | AppSlotDeclaration
  | {
      kind: "contribution";
      target: string;
      id: string;
      order: number;
      component: ComponentType<object>;
    };

export type CreateAppOutlet = (
  declaration: AppSlotDeclaration,
) => AppOutlet<object>;

export function collectAppSlots(
  collected: CollectedAppSlot[],
  createOutlet: CreateAppOutlet,
): AppContext["slots"] {
  const outlets = new Set<string>();
  const contributions = new Set<string>();
  return {
    declare(name, options) {
      const kind = "slots.declare";
      const id = requireSlotId(kind, name);
      requireUniqueId(kind, outlets, id);
      const mode = options === undefined ? "list" : options.mode;
      if (mode !== "single" && mode !== "list")
        throw new Error("slots.declare: invalid mode");
      const declaration: AppSlotDeclaration = {
        kind: "outlet",
        id,
        mode,
        token: Symbol(id),
      };
      collected.push(declaration);
      return createOutlet(declaration);
    },
    register(target, registration) {
      const kind = "slots.register";
      if (
        typeof target !== "string" ||
        !/^[a-z0-9][a-z0-9-]*:[a-zA-Z0-9_-]+$/.test(target)
      )
        throw new Error("slots.register: expected plugin-id:slot-id");
      const id = requireSlotId(kind, registration?.id);
      requireUniqueId(kind, contributions, target + ":" + id);
      const order = registration.order === undefined ? 0 : registration.order;
      if (!Number.isFinite(order))
        throw new Error("slots.register: expected finite order");
      collected.push({
        kind: "contribution",
        target,
        id,
        order,
        component: requireComponent(kind, registration.component),
      });
    },
  };
}
