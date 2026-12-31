import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { BackAction } from "../contract.js";

const actions = new Set<BackAction>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function showBack(action: BackAction) {
  actions.add(action);
  for (const listener of listeners) listener();
  return () => {
    actions.delete(action);
    for (const listener of listeners) listener();
  };
}

export function useBackAction() {
  return useSyncExternalStore(subscribe, () => Array.from(actions).at(-1));
}

export function BackHeader({ action }: { action: BackAction }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    action.onVisibleChange(true);
    ref.current?.focus({ preventScroll: true });
    return () => action.onVisibleChange(false);
  }, [action]);
  return (
    <div
      data-sidebar-back-header=""
      className="flex w-full min-w-0 flex-1 items-center"
    >
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={ref}
              type="button"
              size="icon"
              variant="ghost"
              aria-label={action.backLabel}
              className="h-7 w-8 shrink-0 max-md:pointer-coarse:-mx-1 max-md:pointer-coarse:size-11 max-md:pointer-coarse:[&_[data-icon-root]]:size-5"
              onClick={action.onBack}
            >
              <Icon name="ArrowLeft" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{action.backLabel}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <h2 className="pointer-events-none min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
        {action.title}
      </h2>
    </div>
  );
}
