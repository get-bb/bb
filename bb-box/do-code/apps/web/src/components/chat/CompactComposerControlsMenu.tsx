import { memo, type ReactNode } from "react";
import { EllipsisIcon } from "~/lib/icons";
import { ChoiceMenu, type ChoiceMenuGroup } from "../common/ChoiceMenu";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import {
  composerFloatingLayerProps,
  useComposerMenuProps,
} from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

/** Draws the model's thinking group through `render`, for a menu that holds it among its own. */
export type TraitsMenuGroupsRender = (
  render: (groups: ReadonlyArray<ChoiceMenuGroup>) => ReactNode,
) => ReactNode;

export const CompactComposerControlsMenu = memo(
  function CompactComposerControlsMenu(props: {
    /** The model's traits, when they do not fit beside the composer. */
    traits?: TraitsMenuGroupsRender | undefined;
    size?: "sm" | "xs";
    /**
     * The resting strip keeps this menu mounted out of flow while every block
     * fits inline. Its portaled popup would outlive that transition, so an
     * open menu closes when its trigger hides.
     */
    hidden?: boolean;
  }) {
    const composerMenuProps = useComposerMenuProps();
    const size = props.size ?? "sm";
    const [open, setOpen] = useComposerMenuState(props.hidden);

    const menu = (traitGroups: ReadonlyArray<ChoiceMenuGroup>): ReactNode => (
      <ChoiceMenu
        isMenuOpen={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) composerMenuProps.restoreFocus();
        }}
        placement="above"
        menuWidth="max-content"
        {...composerFloatingLayerProps}
        renderTrigger={(triggerProps) => (
          <ComposerControl
            {...triggerProps}
            size={size}
            className="shrink-0"
            aria-label="More composer controls"
            data-composer-shortcut="composer.effort"
          >
            <ComposerControlIcon icon={EllipsisIcon} size={size} />
          </ComposerControl>
        )}
        groups={[...traitGroups]}
      />
    );
    // Only the model's traits ever overflow here: with none to hold, there is no menu.
    return props.traits ? props.traits(menu) : null;
  },
);
