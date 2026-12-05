import { type ResolvedKeybindingsConfig } from "@bb-box/agents-shared/types";
import { memo, Suspense, useEffect, useState } from "react";
import { Popover } from "@astryxdesign/core/Popover";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { cn } from "~/lib/utils";
import { useCompactTouch } from "~/hooks/useMediaQuery";
import { lazyWithPreload, whenSettled } from "~/lib/lazyWithPreload"; // agents
import { AGENTS_PROVIDER_NAME, type ModelCatalog } from "../../models";
import { ModelIcon } from "./ModelIcon";
import {
  ComposerControl,
  ComposerControlChevron,
  type ComposerControlSize,
} from "./ComposerControl";
import {
  composerFloatingLayerProps,
  useComposerMenuProps,
} from "./composerEventScope";
import { shortcutLabelForCommand } from "../../keybindings";

// agents: the list the picker opens loads on intent (pointer over or focus on the trigger) or once
// the page has settled, not with the composer.
const ModelPickerContent = lazyWithPreload(() =>
  import("./ModelPickerContent").then((module) => ({
    default: module.ModelPickerContent,
  })),
);
const preloadModelPickerContent = () => {
  void ModelPickerContent.preload().catch(() => undefined);
};

export const ProviderModelPicker = memo(function ProviderModelPicker(props: {
  /** The deployment's models; null until they are known (the list is then empty). */
  catalog: ModelCatalog | null;
  /** The model picked (its id). */
  model: string;
  /** Open on every model rather than on the starred ones (a thread something ran in). */
  openOnAllModels?: boolean;
  keybindings?: ResolvedKeybindingsConfig;
  modelIconClassName?: string;
  size?: ComposerControlSize;
  compact?: boolean;
  isComposerOwned?: boolean;
  disabled?: boolean;
  terminalOpen?: boolean;
  open?: boolean;
  triggerClassName?: string;
  onOpenChange?: (open: boolean) => void;
  onModelChange: (model: string) => void;
}) {
  const composerMenuProps = useComposerMenuProps();
  const [uncontrolledIsMenuOpen, setUncontrolledIsMenuOpen] = useState(false);
  const isMenuOpen = props.open ?? uncontrolledIsMenuOpen;
  // On a phone the picker is a bottom sheet (the popover is "adaptive").
  const inSheet = useCompactTouch();
  const size = props.size ?? "sm";
  useEffect(() => whenSettled(preloadModelPickerContent), []); // agents

  const models = props.catalog?.models ?? [];
  // A model the list does not offer (a thread's, on another member's own sign-in) shows by its
  // id: it is what a message goes to (`composerModelOf`).
  const selectedModel = models.find((model) => model.id === props.model);
  const triggerTitle = selectedModel
    ? selectedModel.name
    : props.model || "Choose model";
  const triggerLabel = triggerTitle;

  const setIsMenuOpen = (open: boolean) => {
    props.onOpenChange?.(open);
    if (!open && isMenuOpen && props.isComposerOwned)
      composerMenuProps.restoreFocus();
    if (props.open === undefined) {
      setUncontrolledIsMenuOpen(open);
    }
  };

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }

    const { documentElement, body } = document;
    const previousDocumentOverscrollBehavior =
      documentElement.style.overscrollBehavior;
    const previousBodyOverflow = body.style.overflow;
    const previousBodyPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - documentElement.clientWidth;

    documentElement.style.overscrollBehavior = "contain";
    body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const shouldAllowOverlayScroll = (target: EventTarget | null) => {
      return (
        target instanceof Element &&
        target.closest("[data-model-picker-content]")
      );
    };
    const preventBackgroundWheel = (event: WheelEvent) => {
      if (shouldAllowOverlayScroll(event.target)) {
        return;
      }
      event.preventDefault();
    };
    const preventBackgroundTouchMove = (event: TouchEvent) => {
      if (shouldAllowOverlayScroll(event.target)) {
        return;
      }
      event.preventDefault();
    };

    document.addEventListener("wheel", preventBackgroundWheel, {
      capture: true,
      passive: false,
    });
    document.addEventListener("touchmove", preventBackgroundTouchMove, {
      capture: true,
      passive: false,
    });

    return () => {
      document.removeEventListener("wheel", preventBackgroundWheel, {
        capture: true,
      });
      document.removeEventListener("touchmove", preventBackgroundTouchMove, {
        capture: true,
      });
      documentElement.style.overscrollBehavior =
        previousDocumentOverscrollBehavior;
      body.style.overflow = previousBodyOverflow;
      body.style.paddingRight = previousBodyPaddingRight;
    };
  }, [isMenuOpen]);

  const handleModelChange = (model: string) => {
    if (props.disabled) return;
    props.onModelChange(model);
    setIsMenuOpen(false);
  };

  const shortcutLabel = props.keybindings
    ? shortcutLabelForCommand(props.keybindings, "modelPicker.toggle")
    : null;
  const triggerTooltipContent = shortcutLabel
    ? `${triggerLabel} (${shortcutLabel})`
    : triggerLabel;

  const content = (
    <div
      {...(props.isComposerOwned ? composerFloatingLayerProps : {})}
      className={cn("flex flex-col", inSheet && "h-full min-h-0")}
    >
      <Suspense fallback={null}>
        <ModelPickerContent
          models={models}
          model={props.model}
          openOnAllModels={props.openOnAllModels ?? false}
          {...(props.keybindings ? { keybindings: props.keybindings } : {})}
          terminalOpen={props.terminalOpen ?? false}
          onRequestClose={() => setIsMenuOpen(false)}
          onModelChange={handleModelChange}
          inSheet={inSheet}
        />
      </Suspense>
    </div>
  );

  // The picker: Astryx's popover off a composer control that shows the provider's mark and the
  // model's name.
  return (
    <Popover
      presentation="adaptive"
      label="Choose model"
      placement="above"
      alignment="start"
      // A sheet keeps its own inset, so the search field clears the grabber.
      padding={inSheet ? 2 : 0}
      isOpen={isMenuOpen}
      onOpenChange={(open) => {
        if (props.disabled) {
          setIsMenuOpen(false);
          return;
        }
        setIsMenuOpen(open);
      }}
      content={isMenuOpen ? content : null}
    >
      <Tooltip content={triggerTooltipContent} isEnabled={!isMenuOpen}>
        <ComposerControl
          size={size}
          data-chat-provider-model-picker="true"
          onPointerEnter={preloadModelPickerContent}
          onFocus={preloadModelPickerContent}
          className={cn(
            "min-w-0 shrink justify-between whitespace-nowrap",
            props.compact
              ? "max-w-42 shrink-0"
              : !props.isComposerOwned && "max-w-48 sm:max-w-56",
            props.triggerClassName,
          )}
          disabled={props.disabled}
        >
          <span
            className={cn(
              "flex min-w-0 flex-1 items-center",
              size === "xs" ? "gap-1" : "gap-1.5",
            )}
          >
            {props.catalog !== null ? (
              <ModelIcon
                fallbackName={AGENTS_PROVIDER_NAME}
                model={props.model}
                className="size-4"
                iconClassName={cn("size-4", props.modelIconClassName)}
              />
            ) : null}
            <span
              className="min-w-0 flex-1 overflow-hidden truncate"
              data-chat-provider-model-picker-label="true"
            >
              {triggerTitle}
            </span>
          </span>
          <span aria-hidden="true" className="flex items-center">
            <ComposerControlChevron size={size} />
          </span>
        </ComposerControl>
      </Tooltip>
    </Popover>
  );
});
