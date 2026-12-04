import { IconButton } from "@astryxdesign/core/IconButton";
import { Item } from "@astryxdesign/core/Item";
import { Kbd } from "@astryxdesign/core/Kbd";
import { createContext, memo, use } from "react";
import { StarIcon } from "~/lib/icons";
import { getDisplayModelName } from "./providerIconUtils";
import { cn } from "~/lib/utils";
import { ModelIcon } from "./ModelIcon";
import { modelVendor } from "../../modelVendors"; // do-code
import { DO_CODE_PROVIDER_NAME } from "../../models";

/** The picker's listbox: which row is highlighted, and what choosing one does. */
export const ModelPickerListContext = createContext<{
  listId: string;
  highlightedKey: string | null;
  onHighlight: (modelKey: string) => void;
  onSelect: (modelKey: string) => void;
}>({
  listId: "",
  highlightedKey: null,
  onHighlight: () => {},
  onSelect: () => {},
});

export const modelOptionId = (listId: string, modelKey: string) =>
  `${listId}-${modelKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/**
 * A keyboard shortcut label ("⌘1", "Ctrl+1") as Astryx's Kbd keys ("mod+1"): modifiers it
 * names itself, the rest as written.
 */
function kbdKeys(label: string): string {
  return label
    .replace(/⌘/g, "mod+")
    .replace(/⌥/g, "alt+")
    .replace(/⇧/g, "shift+")
    .replace(/⌃/g, "ctrl+")
    .replace(/\+\+/g, "+")
    .toLowerCase();
}

// Rows take the model's fields rather than the picker's item object, and one shared toggle
// handler, because the picker rebuilds its items on every search keystroke; that keeps memo
// effective for rows whose content did not change.
export const ModelListRow = memo(function ModelListRow(props: {
  modelKey: string;
  slug: string;
  name: string;
  /** Where the model comes from (its maker); a leading mention of it is left out of the name. */
  subProvider?: string | undefined;
  isFavorite: boolean;
  isSelected: boolean;
  jumpLabel?: string | null;
  onToggleFavorite: (slug: string) => void;
}) {
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };
  // do-code: under a model, where it comes from, not "Do Code".
  const providerLabel = modelVendor(props.slug)?.label ?? DO_CODE_PROVIDER_NAME;

  const list = use(ModelPickerListContext);
  const modelKey = props.modelKey;
  const highlighted = list.highlightedKey === modelKey;

  return (
    <div
      id={modelOptionId(list.listId, modelKey)}
      role="option"
      aria-selected={props.isSelected}
      data-highlighted={highlighted || undefined}
      className="relative w-full min-w-0 max-w-full rounded-(--radius-element) cursor-pointer"
      onMouseMove={() => {
        if (!highlighted) list.onHighlight(modelKey);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => list.onSelect(modelKey)}
    >
      <Item
        density="compact"
        isHighlighted={highlighted}
        isSelected={props.isSelected}
        isDisabled={false}
        label={
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate font-medium">
              {getDisplayModelName(model)}
            </span>
          </span>
        }
        description={
          <span className="flex min-w-0 items-center gap-1.5">
            <ModelIcon
              fallbackName={DO_CODE_PROVIDER_NAME}
              model={props.slug}
              className="size-3"
              iconClassName="size-3"
            />
            <span className="truncate">{providerLabel}</span>
          </span>
        }
        endContent={
          <span className="flex shrink-0 items-center gap-1.5">
            {props.jumpLabel ? <Kbd keys={kbdKeys(props.jumpLabel)} /> : null}
            <IconButton
              size="sm"
              variant="ghost"
              className="-me-1"
              label={
                props.isFavorite ? "Remove from favorites" : "Add to favorites"
              }
              tooltip={
                props.isFavorite ? "Remove from favorites" : "Add to favorites"
              }
              isDisabled={false}
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.slug);
              }}
              onMouseDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              icon={
                <StarIcon
                  className={cn(
                    "size-3.5",
                    props.isFavorite &&
                      "fill-current text-(--color-icon-warning)",
                  )}
                />
              }
            />
          </span>
        }
      />
    </div>
  );
});
