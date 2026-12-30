import { createElement, type ReactElement, type ReactNode } from "react";
import type { Service } from "./contract.js";
import { useScope } from "./runtime.js";

export { runtime, useScope } from "./runtime.js";

export function drawOutlet(input: {
  of: Service;
  slot: string;
  props?: object;
  only?: string;
  children?: ReactNode;
}): ReactElement | null {
  const scope = useScope();
  if (!scope.Outlet)
    throw new Error("This plugin's app entry does not use @get-bb/plugin");
  return createElement(scope.Outlet, {
    service: input.of,
    slot: input.slot,
    props: input.props ?? {},
    ...(input.only !== undefined && { only: input.only }),
    children: input.children,
  });
}
