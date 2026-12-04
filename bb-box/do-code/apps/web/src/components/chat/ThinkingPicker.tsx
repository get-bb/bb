// do-code: how hard the model thinks, as the composer and Settings → New threads offer it: the
// levels the model has (the catalog's), with the default marked.
import { memo } from "react";
import { BrainIcon } from "~/lib/icons";
import { Badge } from "@astryxdesign/core/Badge";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { ChoiceMenu, type ChoiceMenuGroup } from "../common/ChoiceMenu";
import { cn } from "~/lib/utils";
import {
  THINKING_TITLE,
  thinkingLabel,
  type ThinkingLevel,
} from "../../models";
import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  type ComposerControlSize,
} from "./ComposerControl";
import {
  composerFloatingLayerProps,
  useComposerMenuProps,
} from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

/** The menu's id for the thinking group (the "reasoning effort" option). */
const THINKING_GROUP_ID = "reasoningEffort";

function DefaultBadge() {
  return <Badge label="Default" />;
}

export type ThinkingChoice = {
  /** The levels the model offers, least first; a model with none shows no picker. */
  readonly levels: readonly ThinkingLevel[];
  /** The level it thinks at now. */
  readonly thinking: ThinkingLevel | undefined;
  /** The level it thinks at when nobody says. */
  readonly defaultThinking: ThinkingLevel | undefined;
  readonly onChange: (thinking: ThinkingLevel) => void;
};

/** The thinking picker's group, for a menu that holds it among its own. */
export function thinkingMenuGroup(choice: ThinkingChoice): ChoiceMenuGroup {
  return {
    kind: "choice",
    id: THINKING_GROUP_ID,
    title: THINKING_TITLE,
    label: THINKING_TITLE,
    value: choice.thinking ?? "",
    onChange: (value) => {
      const level = choice.levels.find((one) => one === value);
      if (level !== undefined) choice.onChange(level);
    },
    options: choice.levels.map((level) => ({
      value: level,
      label: thinkingLabel(level),
      ...(level === choice.defaultThinking
        ? { endContent: <DefaultBadge /> }
        : {}),
      isDisabled: false,
    })),
  };
}

/**
 * The level a shortcut steps to from `current`, through the levels in `direction`, wrapping
 * round. Null for a model with fewer than two.
 */
export function nextThinking(
  levels: readonly ThinkingLevel[],
  current: ThinkingLevel | undefined,
  defaultThinking: ThinkingLevel | undefined,
  direction: 1 | -1,
): ThinkingLevel | null {
  if (levels.length < 2) return null;
  const ordered = direction > 0 ? levels : levels.toReversed();
  const position =
    [current, defaultThinking]
      .map((value) => ordered.findIndex((level) => level === value))
      .find((index) => index >= 0) ?? -1;
  return (
    [
      ...ordered.slice(position + 1),
      ...ordered.slice(0, Math.max(position, 0)),
    ][0] ?? null
  );
}

export const ThinkingPicker = memo(function ThinkingPicker({
  levels,
  thinking,
  defaultThinking,
  onChange,
  triggerClassName,
  isComposerOwned,
  size = "sm",
  hidden = false,
  disabled = false,
}: ThinkingChoice & {
  triggerClassName?: string;
  isComposerOwned?: boolean;
  size?: ComposerControlSize;
  hidden?: boolean;
  disabled?: boolean;
}) {
  const composerMenuProps = useComposerMenuProps();
  const [isMenuOpen, setIsMenuOpen] = useComposerMenuState(hidden || disabled);
  if (levels.length === 0) {
    return null;
  }
  const groups = [
    thinkingMenuGroup({ levels, thinking, defaultThinking, onChange }),
  ];
  const triggerLabel = thinking === undefined ? "" : thinkingLabel(thinking);

  return (
    <ChoiceMenu
      isMenuOpen={isMenuOpen}
      onOpenChange={(open) => {
        setIsMenuOpen(open && !disabled);
        if (!open && isComposerOwned) composerMenuProps.restoreFocus();
      }}
      renderTrigger={(triggerProps) => (
        <Tooltip content={triggerLabel}>
          <ComposerControl
            {...triggerProps}
            disabled={disabled}
            aria-label={triggerLabel}
            data-composer-shortcut={
              isComposerOwned ? "composer.effort" : undefined
            }
            size={size}
            className={cn("shrink-0 whitespace-nowrap", triggerClassName)}
          >
            {
              <>
                <ComposerControlIcon icon={BrainIcon} size={size} />
                <span data-composer-control-label>{triggerLabel}</span>
                <ComposerControlChevron size={size} />
              </>
            }
          </ComposerControl>
        </Tooltip>
      )}
      menuWidth="max-content"
      placement="above"
      {...(isComposerOwned ? composerFloatingLayerProps : {})}
      groups={groups}
    />
  );
});
