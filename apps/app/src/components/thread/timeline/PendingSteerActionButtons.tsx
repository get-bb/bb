import { Icon, type IconName } from "@bb/shared-ui/icon";

export interface PendingSteerRowActions {
  onForce: () => void;
  onEdit?: () => void;
  onCancel: () => void;
  busy: boolean;
}

function PendingSteerActionButton({
  icon,
  label,
  ariaLabel,
  onClick,
  disabled,
}: {
  icon: IconName;
  label: string;
  ariaLabel: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      aria-label={ariaLabel}
      className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon name={icon} className="size-3" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

export function PendingSteerActionButtons({
  actions,
}: {
  actions: PendingSteerRowActions;
}) {
  return (
    <div className="flex items-center gap-1" data-pending-steer-actions="">
      <PendingSteerActionButton
        icon="Zap"
        label="Force"
        ariaLabel="Interrupt current work and send now"
        onClick={actions.onForce}
        disabled={actions.busy}
      />
      {actions.onEdit !== undefined ? (
        <PendingSteerActionButton
          icon="Edit"
          label="Edit"
          ariaLabel="Edit pending steer"
          onClick={actions.onEdit}
          disabled={actions.busy}
        />
      ) : null}
      <PendingSteerActionButton
        icon="X"
        label="Cancel"
        ariaLabel="Cancel steer and return to input"
        onClick={actions.onCancel}
        disabled={actions.busy}
      />
    </div>
  );
}
