import { Icon } from "@bb/shared-ui/icon";

export interface PendingSteerRowActions {
  onForce: () => void;
  busy: boolean;
}

export function PendingSteerActionButtons({
  actions,
}: {
  actions: PendingSteerRowActions;
}) {
  return (
    <div className="flex items-center gap-1" data-pending-steer-actions="">
      <button
        type="button"
        disabled={actions.busy}
        onClick={(event) => {
          event.stopPropagation();
          actions.onForce();
        }}
        aria-label="Interrupt current work and send now"
        className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      >
        <Icon name="Zap" className="size-3" aria-hidden="true" />
        <span>Force</span>
      </button>
    </div>
  );
}
