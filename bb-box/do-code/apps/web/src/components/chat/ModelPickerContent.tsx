import {
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@do-code/shared/types";
import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { SearchIcon } from "~/lib/icons";
import {
  ModelListRow,
  ModelPickerListContext,
  modelOptionId,
} from "./ModelListRow";
import { rankModelPickerSearch } from "./modelPickerSearch";
import { modelVendor } from "../../modelVendors"; // do-code
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useModelPickerShown } from "../../modelPickerVisibility";
import { keybindingsAtom } from "../../state/server";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import { useFavoriteModels, useToggleModelFavorite } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { DO_CODE_PROVIDER_NAME, type ModelOption } from "../../models";

/** What the picker's search reads as a model's provider: Do Code's. */
const SEARCH_DRIVER = "do-code";

type ModelPickerItem = {
  slug: string;
  name: string;
  /** Where the model comes from (its maker), which the search also reads. */
  subProvider?: string;
};

/** The two lists the picker shows: the starred models, or all of them. */
export type ModelPickerView = "favorites" | "all";

/** The next list the provider shortcuts move to: all the models only where there are any. */
export function adjacentModelPickerView(input: {
  view: ModelPickerView;
  hasModels: boolean;
  direction: 1 | -1;
}): ModelPickerView {
  const views: ModelPickerView[] = input.hasModels
    ? ["favorites", "all"]
    : ["favorites"];
  const index = views.indexOf(input.view);
  return views[
    index < 0
      ? input.direction === 1
        ? 0
        : views.length - 1
      : (index + input.direction + views.length) % views.length
  ]!;
}

/** A row's key in the list. */
const modelKeyOf = (slug: string) => `model:${slug}`;

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 52;

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label =
      command &&
      shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

// Owns the list's measured height, which changes on every resize without touching the picker's
// model lists.
function ModelPickerList({
  listRef,
  listId,
  itemKeys,
  extraData,
  renderItem,
}: {
  listRef: RefObject<LegendListRef | null>;
  listId: string;
  itemKeys: ReadonlyArray<string>;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const [contentSize, setContentSize] = useState(
    () => itemKeys.length * MODEL_LIST_ESTIMATED_ITEM_SIZE,
  );
  useLayoutEffect(
    () => listRef.current?.getState().listen("totalSize", setContentSize),
    [listRef],
  );

  return (
    <div
      id={listId}
      role="listbox"
      aria-label="Models"
      className="relative min-h-0 overflow-hidden"
      style={{
        height:
          itemKeys.length === 0
            ? 0
            : `calc(${contentSize}px + var(--spacing) * 3)`,
      }}
    >
      <LegendList<string>
        ref={listRef}
        data={itemKeys}
        extraData={extraData}
        keyExtractor={(modelKey) => modelKey}
        renderItem={renderItem}
        estimatedItemSize={MODEL_LIST_ESTIMATED_ITEM_SIZE}
        drawDistance={480}
        recycleItems
        contentContainerClassName="px-1.5"
        ItemSeparatorComponent={ModelListSeparator}
        className="h-full overflow-x-hidden overscroll-y-contain py-1.5"
      />
    </div>
  );
}

// Capture phase, so model and provider shortcuts win over the composer underneath.
function WindowKeyDownListener({
  onKeyDown,
}: {
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const handleKeyDown = useEffectEvent(onKeyDown);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  }, []);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  /** The deployment's models, in the catalog's order. */
  models: ReadonlyArray<ModelOption>;
  /** The model picked (its id). */
  model: string;
  /** Open on every model rather than on the starred ones. */
  openOnAllModels: boolean;
  keybindings?: ResolvedKeybindingsConfig;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onModelChange: (model: string) => void;
  /** Drawn in a bottom sheet: it fills the sheet rather than sizing itself as a popover. */
  inSheet?: boolean;
}) {
  const {
    keybindings: providedKeybindings,
    onModelChange,
    onRequestClose,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  useModelPickerShown();
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const listId = useId();
  const favorites = useFavoriteModels();
  const activeModelSlug =
    props.models.find((option) => option.id === props.model)?.id ?? props.model;
  const activeModelKey = activeModelSlug ? modelKeyOf(activeModelSlug) : null;
  const [view, setView] = useState<ModelPickerView>(() =>
    props.openOnAllModels || favorites.length === 0 ? "all" : "favorites",
  );
  const favoritesSet = new Set(favorites);
  const serverKeybindings = useAtomValue(keybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleModelFavorite();

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  // In a sheet, on a phone, the search waits for a tap: focusing it brings up the keyboard, which
  // would cover the list and push the sheet's top, the search with it, out of sight.
  const focusesSearch = !props.inSheet;

  const handleSelectView = (next: ModelPickerView) => {
    setView(next);
    if (!focusesSearch) return;
    window.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  useLayoutEffect(() => {
    if (!focusesSearch) return;
    focusSearchInput();
    const frame = window.requestAnimationFrame(() => {
      focusSearchInput();
    });
    const timeout = window.setTimeout(() => {
      focusSearchInput();
    }, 0);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [focusSearchInput, focusesSearch]);

  const handleModelSelect = (modelSlug: string) => {
    if (props.models.some((model) => model.id === modelSlug))
      onModelChange(modelSlug);
  };

  const modelJumpShortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;

  const flatModels: ModelPickerItem[] = props.models.map((model) => {
    // do-code: a model is searched for by its maker as well.
    const subProvider = modelVendor(model.id)?.label;
    return {
      slug: model.id,
      name: model.name,
      ...(subProvider ? { subProvider } : {}),
    };
  });

  const isSearching = searchQuery.trim().length > 0;

  const visibleModels = (() => {
    if (searchQuery.trim()) {
      return rankModelPickerSearch(flatModels, searchQuery, (model) => ({
        name: model.name,
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: SEARCH_DRIVER,
        providerDisplayName: DO_CODE_PROVIDER_NAME,
        isFavorite: favoritesSet.has(model.slug),
      }));
    }
    // The starred models in the catalog's order; or all of them, the starred ones first.
    if (view === "favorites")
      return flatModels.filter((model) => favoritesSet.has(model.slug));
    return [
      ...flatModels.filter((model) => favoritesSet.has(model.slug)),
      ...flatModels.filter((model) => !favoritesSet.has(model.slug)),
    ];
  })();

  // The first selectable models get the numbered jump shortcuts, in list order.
  const modelJumpModelKeys = visibleModels
    .slice(0, MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length)
    .map((model) => modelKeyOf(model.slug));
  const filteredItemKeys = visibleModels.map((model) => modelKeyOf(model.slug));
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map((model) => [modelKeyOf(model.slug), model] as const),
    ))();

  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const modelListExtraData = {
    favoritesSet,
    modelJumpLabelByKey,
    activeModelKey,
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || isCommandPaletteOpen()) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (
      command === "modelPicker.previousProvider" ||
      command === "modelPicker.nextProvider"
    ) {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerView({
        view,
        hasModels: props.models.length > 0,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
      });
      setSearchQuery("");
      handleSelectView(next);
      return;
    }
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    const model = targetModelKey
      ? filteredModelByKey.get(targetModelKey)
      : undefined;
    if (!model) {
      return;
    }
    handleModelSelect(model.slug);
  };

  // The highlighted row: the one moved to with the arrow keys or the pointer, else the first
  // selectable row, so Enter in the search field takes the best match.
  const enabledItemKeys = filteredItemKeys;
  const highlightedModelKey =
    highlightedKey !== null && enabledItemKeys.includes(highlightedKey)
      ? highlightedKey
      : (enabledItemKeys[0] ?? null);

  const selectItem = (modelKey: string) => {
    const model = filteredModelByKey.get(modelKey);
    if (model) handleModelSelect(model.slug);
  };

  const moveHighlight = (direction: 1 | -1 | "first" | "last") => {
    if (enabledItemKeys.length === 0) return;
    const current =
      highlightedModelKey === null
        ? -1
        : enabledItemKeys.indexOf(highlightedModelKey);
    const nextIndex =
      direction === "first"
        ? 0
        : direction === "last"
          ? enabledItemKeys.length - 1
          : Math.min(
              enabledItemKeys.length - 1,
              Math.max(0, current + direction),
            );
    const nextKey = enabledItemKeys[nextIndex]!;
    setHighlightedKey(nextKey);
    const index = filteredItemKeys.indexOf(nextKey);
    if (index >= 0) {
      void modelListRef.current?.scrollIndexIntoView?.({
        index,
        animated: false,
      });
    }
  };

  const listContext = {
    listId,
    highlightedKey: highlightedModelKey,
    onHighlight: setHighlightedKey,
    onSelect: selectItem,
  };

  return (
    <>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={cn(
          "relative flex flex-row overflow-hidden",
          // In a sheet, clear of its grabber, which is drawn over the sheet's top edge.
          props.inSheet
            ? "h-full min-h-0 w-full pt-3"
            : "max-h-86.5 w-screen max-w-90",
        )}
        style={
          isSearching && !props.inSheet ? { height: searchHeight } : undefined
        }
        data-model-picker-content="true"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            className="border-b border-border p-1.5"
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <TextInput
              ref={searchInputRef}
              label="Search models"
              isLabelHidden
              size="sm"
              startIcon={SearchIcon}
              placeholder="Search models..."
              value={searchQuery}
              autoComplete="off"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={
                highlightedModelKey
                  ? modelOptionId(listId, highlightedModelKey)
                  : undefined
              }
              onChange={(value) => {
                if (!isSearching)
                  setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                setSearchQuery(value);
                setHighlightedKey(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  moveHighlight(e.key === "ArrowDown" ? 1 : -1);
                  return;
                }
                if ((e.key === "Home" || e.key === "End") && e.ctrlKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  moveHighlight(e.key === "Home" ? "first" : "last");
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose?.();
                  return;
                }
                if (e.key === "Enter" && highlightedModelKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  selectItem(highlightedModelKey);
                  return;
                }
                e.stopPropagation();
              }}
            />
          </div>

          <ModelPickerListContext value={listContext}>
            <ModelPickerList
              listRef={modelListRef}
              listId={listId}
              itemKeys={filteredItemKeys}
              extraData={{ ...modelListExtraData, highlightedModelKey }}
              renderItem={({ item: modelKey }) => {
                const model = filteredModelByKey.get(modelKey);
                if (!model) {
                  return null;
                }
                return (
                  <ModelListRow
                    key={modelKey}
                    modelKey={modelKey}
                    slug={model.slug}
                    name={model.name}
                    subProvider={model.subProvider}
                    isFavorite={favoritesSet.has(model.slug)}
                    isSelected={modelKey === activeModelKey}
                    jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                    onToggleFavorite={toggleFavorite}
                  />
                );
              }}
            />
          </ModelPickerListContext>
          {filteredItemKeys.length === 0 ? (
            <div className="px-3 py-4 text-center text-muted-foreground text-xs">
              No models found
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
});
