import {
  CopyIcon,
  MoonIcon,
  PaintbrushIcon,
  PenLineIcon,
  PlusIcon,
  SunIcon,
  Trash2Icon,
  UploadIcon,
} from "~/lib/icons";
import { useState, type ReactElement } from "react";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import { readThemeHalvesRaw } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import {
  getThemeDefinition,
  singleAppearanceOf,
  getThemeModes,
  removeCustomThemes,
  serializeThemeFile,
  type ThemeAppearance,
  type ThemeDefinition,
  type ThemeHalves,
  ORCHID_THEME,
  EMBER_THEME,
  GROVE_THEME,
  IRIS_THEME,
  OCEAN_THEME,
} from "../../themePalette";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { OutlineHeading } from "../common/OutlineHeading";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { saveMade } from "~/lib/saveMade";
import { stackedThreadToast, toastManager } from "~/toasts";
import { ThemeImportDialog } from "./ThemeImportDialog";
import { searchableSetting } from "./settingsSearch";
import { useThemeEditorStore } from "./themeEditorStore";
import {
  STANDARD_THEME_CARDS,
  getThemeCardDefinition,
  previewColorsOf,
  ThemePreviewCircles,
  ThemePreviewCircle,
  type ThemeCardDefinition,
  type ThemeMode,
} from "./ThemePreviewCircles";
import { ThemeWireframe } from "./ThemeWireframe";

const MAINTAINER_THEMES: ReadonlyArray<ThemeDefinition> = [
  ORCHID_THEME,
  GROVE_THEME,
  OCEAN_THEME,
  EMBER_THEME,
  IRIS_THEME,
];

function collectionVariantLabels(
  themes: ReadonlyArray<ThemeDefinition>,
): ReadonlyArray<string> {
  if (themes.length === 0) return [];
  const words = themes.map((theme) => theme.label.trim().split(/\s+/));
  const firstWords = words[0]!;
  const sharedWordCount = firstWords.findIndex((word, index) =>
    words.some(
      (labelWords) =>
        labelWords[index]?.toLocaleLowerCase() !== word.toLocaleLowerCase(),
    ),
  );
  const prefixLength =
    sharedWordCount === -1 ? firstWords.length - 1 : sharedWordCount;

  return themes.map((theme, index) => {
    const shortLabel = words[index]
      ?.slice(Math.max(0, prefixLength))
      .join(" ")
      .trim();
    return shortLabel || theme.label;
  });
}

function ThemeVariantTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      {children}
    </Tooltip>
  );
}

function ThemeLibraryCard({
  theme,
  isActive,
  onUse,
  onUseMode,
  activeModes,
  onEdit,
  onDuplicate,
  onDownload,
  onRemove,
  variantNavigation,
}: {
  theme: ThemeCardDefinition;
  isActive: boolean;
  onUse: () => void;
  onUseMode: (mode: ThemeMode) => void;
  activeModes: ReadonlyArray<ThemeMode>;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onDownload?: () => void;
  onRemove?: () => void;
  variantNavigation?: {
    collectionLabel: string;
    options: ReadonlyArray<{
      themeIndex: number;
      label: string;
      activeModes: ReadonlyArray<ThemeMode>;
      preview: ThemeCardDefinition["previews"][number];
    }>;
    onSelectAndUse: (themeIndex: number, mode: ThemeAppearance) => void;
  };
}) {
  const cardModes = theme.previews.map((preview) => preview.mode);
  const [radialModeOpen, setRadialModeOpen] = useState<ThemeAppearance | null>(
    null,
  );
  const radialModeGroups = (["light", "dark"] as const).map((mode) => {
    const options =
      variantNavigation?.options.flatMap((option) => {
        const preview = option.preview;
        return preview.mode === mode ? [{ option, preview }] : [];
      }) ?? [];
    return {
      mode,
      options,
      selected:
        options.find(({ option }) => option.activeModes.includes(mode)) ??
        options[0],
    };
  });
  return (
    <Tooltip
      hasHoverIndication={false}
      content={
        variantNavigation
          ? "Use the first variants for light and dark"
          : cardModes.length > 1
            ? "Use for both light and dark"
            : `Use for ${cardModes[0]} mode only`
      }
    >
      <div
        className={cn(
          "cursor-pointer overflow-hidden rounded-xl border border-border bg-card transition-colors hover:bg-accent",
          isActive && "border-foreground",
        )}
        data-theme-library-card={theme.id}
        onClick={onUse}
      >
        <div className="relative">
          {variantNavigation ? (
            <div
              aria-label="Light and dark theme variants"
              className="relative h-20"
              role="group"
              onBlurCapture={(event) => {
                const nextTarget = event.relatedTarget;
                if (
                  !(nextTarget instanceof Node) ||
                  !event.currentTarget.contains(nextTarget)
                ) {
                  setRadialModeOpen(null);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setRadialModeOpen(null);
              }}
              onMouseLeave={() => setRadialModeOpen(null)}
            >
              {radialModeGroups.map(({ mode, options, selected }) => {
                if (!selected) return null;
                const rootOffsetX = mode === "light" ? -52 : 52;
                const isOpen = radialModeOpen === mode;
                const isActive = selected.option.activeModes.includes(mode);
                const modeLabel = mode === "light" ? "Light" : "Dark";
                return (
                  <div className="contents" key={mode}>
                    <ThemeVariantTooltip
                      label={`${modeLabel}: ${selected.option.label}`}
                    >
                      <button
                        aria-label={
                          options.length > 1
                            ? `Choose ${mode} variant, ${options.length} options, currently ${selected.option.label}`
                            : `Use ${mode} variant, currently ${selected.option.label}`
                        }
                        aria-pressed={isActive}
                        className="absolute left-1/2 top-2 z-20 flex size-14 items-center justify-center rounded-full outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
                        style={{
                          transform: `translateX(calc(-50% + ${rootOffsetX}px))`,
                        }}
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          variantNavigation.onSelectAndUse(
                            selected.option.themeIndex,
                            mode,
                          );
                        }}
                        onFocus={() => setRadialModeOpen(mode)}
                        onMouseEnter={() => setRadialModeOpen(mode)}
                      >
                        <ThemePreviewCircle
                          colors={selected.preview.colors}
                          mode={selected.preview.mode}
                        />
                        {isActive ? (
                          <span
                            aria-hidden
                            className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-inset ring-foreground"
                          />
                        ) : null}
                        {isActive ? (
                          <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-(--shadow-low)">
                            {mode === "light" ? (
                              <SunIcon className="size-2.5" />
                            ) : (
                              <MoonIcon className="size-2.5" />
                            )}
                          </span>
                        ) : null}
                      </button>
                    </ThemeVariantTooltip>
                    <span
                      className="pointer-events-none absolute bottom-0 left-1/2 inline-flex max-w-24 -translate-x-1/2 items-center gap-1 text-2xs font-medium text-foreground"
                      style={{ marginLeft: rootOffsetX }}
                    >
                      <span className="truncate">{selected.option.label}</span>
                      {options.length > 1 ? (
                        <span className="shrink-0 rounded-full bg-muted px-1 text-3xs text-muted-foreground">
                          +{options.length - 1}
                        </span>
                      ) : null}
                    </span>
                    {options.length > 1
                      ? options.map(({ option, preview }, optionIndex) => {
                          const progress =
                            optionIndex / (options.length - 1) - 0.5;
                          const childOffsetX = rootOffsetX + progress * 68;
                          const childOffsetY = Math.abs(progress) * 10;
                          const optionIsActive =
                            option.activeModes.includes(mode);
                          return (
                            <ThemeVariantTooltip
                              key={option.label}
                              label={`Use ${option.label} for ${mode} mode`}
                            >
                              <button
                                aria-label={`Use ${option.label} for ${mode} mode${optionIsActive ? ", currently active" : ""}`}
                                aria-pressed={optionIsActive}
                                className={cn(
                                  "absolute left-1/2 top-1 z-30 flex size-7 items-center justify-center rounded-full bg-background shadow-sm outline-none transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-(--focus-outline-color)",
                                  optionIsActive
                                    ? "ring-2 ring-inset ring-foreground"
                                    : "ring-1 ring-border",
                                )}
                                style={{
                                  opacity: isOpen ? 1 : 0,
                                  pointerEvents: isOpen ? "auto" : "none",
                                  transform: `translate(calc(-50% + ${isOpen ? childOffsetX : rootOffsetX}px), ${isOpen ? childOffsetY : 28}px) scale(${isOpen ? 1 : 0.55})`,
                                  transitionDelay: isOpen
                                    ? `${optionIndex * 35}ms`
                                    : "0ms",
                                }}
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  variantNavigation.onSelectAndUse(
                                    option.themeIndex,
                                    mode,
                                  );
                                }}
                                onFocus={() => setRadialModeOpen(mode)}
                                onMouseEnter={() => setRadialModeOpen(mode)}
                              >
                                <span className="pointer-events-none scale-[0.43]">
                                  <ThemePreviewCircle
                                    colors={preview.colors}
                                    mode={preview.mode}
                                  />
                                </span>
                              </button>
                            </ThemeVariantTooltip>
                          );
                        })
                      : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <ThemePreviewCircles
              label={theme.label}
              activeModes={activeModes}
              onSelectMode={onUseMode}
              previews={theme.previews}
            />
          )}
        </div>
        <div className="flex items-center gap-2 px-3 pb-3 pt-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <button
                aria-label={`Use ${variantNavigation ? `${variantNavigation.collectionLabel}, ${theme.label} variant` : `${theme.label} theme`}${isActive ? ", currently active" : ""}`}
                aria-pressed={isActive}
                className="min-w-0 cursor-pointer truncate rounded-sm text-left text-(length:--text-body-size) font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-(--focus-outline-color)"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onUse();
                }}
              >
                {variantNavigation?.collectionLabel ?? theme.label}
              </button>
            </div>
          </div>
          {onEdit || onDuplicate || onDownload || onRemove ? (
            <div className="flex shrink-0 items-center gap-1">
              {onDuplicate ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={`Duplicate ${theme.label}`}
                  tooltip={"Duplicate theme"}
                  icon={<CopyIcon className="size-3.5" />}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDuplicate();
                  }}
                />
              ) : null}
              {onEdit ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={`Edit ${theme.label}`}
                  tooltip={"Edit theme"}
                  icon={<PenLineIcon className="size-3.5" />}
                  onClick={(event) => {
                    event.stopPropagation();
                    onEdit();
                  }}
                />
              ) : null}
              {onDownload ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={`Export ${theme.label}`}
                  tooltip={"Export theme file"}
                  icon={<UploadIcon className="size-3.5" />}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDownload();
                  }}
                />
              ) : null}
              {onRemove ? (
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={
                    variantNavigation
                      ? `Remove themes from ${variantNavigation.collectionLabel}`
                      : `Remove ${theme.label}`
                  }
                  tooltip={variantNavigation ? "Remove themes" : "Remove theme"}
                  icon={<Trash2Icon className="size-3.5" />}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove();
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Tooltip>
  );
}

function CustomThemeCollectionCard({
  themes,
  activeModesFor,
  onUse,
  onUseMode,
  onDuplicate,
  onEdit,
  onDownload,
  onRemove,
}: {
  themes: ReadonlyArray<ThemeDefinition>;
  activeModesFor: (themeId: string) => ReadonlyArray<ThemeMode>;
  onUse: (theme: ThemeDefinition) => void;
  onUseMode: (theme: ThemeDefinition, mode: ThemeMode) => void;
  onDuplicate: (theme: ThemeDefinition) => void;
  onEdit: (theme: ThemeDefinition) => void;
  onDownload: (theme: ThemeDefinition) => void;
  onRemove: (theme: ThemeDefinition) => void;
}) {
  const [variantIndex, setVariantIndex] = useState(() => {
    const activeIndex = themes.findIndex(
      (theme) => activeModesFor(theme.id).length > 0,
    );
    return activeIndex < 0 ? 0 : activeIndex;
  });
  const safeIndex = Math.min(variantIndex, themes.length - 1);
  const theme = themes[safeIndex];

  if (variantIndex !== safeIndex) setVariantIndex(safeIndex);

  if (!theme) return null;
  const collectionLabel = theme.collection?.label ?? theme.label;
  const variantLabels = collectionVariantLabels(themes);
  const defaultLightTheme = themes.find((candidate) =>
    getThemeModes(candidate).includes("light"),
  );
  const defaultDarkTheme = themes.find((candidate) =>
    getThemeModes(candidate).includes("dark"),
  );
  const selectCollectionDefaults = () => {
    if (themes.length === 1) {
      onUse(theme);
      return;
    }
    if (defaultLightTheme) onUseMode(defaultLightTheme, "light");
    if (defaultDarkTheme) onUseMode(defaultDarkTheme, "dark");
    setVariantIndex(0);
  };

  return (
    <ThemeLibraryCard
      activeModes={activeModesFor(theme.id)}
      isActive={false}
      onDownload={() => onDownload(theme)}
      onDuplicate={() => onDuplicate(theme)}
      onEdit={() => onEdit(theme)}
      onRemove={() => onRemove(theme)}
      onUse={selectCollectionDefaults}
      onUseMode={(mode) => onUseMode(theme, mode)}
      theme={getThemeCardDefinition(theme)}
      {...(themes.length > 1
        ? {
            variantNavigation: {
              collectionLabel,
              options: themes.flatMap((variant, themeIndex) =>
                getThemeCardDefinition(variant).previews.map((preview) => ({
                  themeIndex,
                  label: variantLabels[themeIndex] ?? variant.label,
                  activeModes: activeModesFor(variant.id),
                  preview,
                })),
              ),
              onSelectAndUse: (themeIndex, mode) => {
                const selectedTheme = themes[themeIndex];
                if (!selectedTheme) return;
                setVariantIndex(themeIndex);
                onUseMode(selectedTheme, mode);
              },
            },
          }
        : {})}
    />
  );
}

export function ThemeLibrary({
  theme,
  setTheme,
  appearanceMode,
  setAppearanceMode,
  customThemes,
  initialAppearance,
  refreshTheme,
  isImportOpen,
  onImportOpenChange,
  themeHalves,
  setThemeHalf,
}: {
  theme: string;
  setTheme: (theme: string) => boolean;
  appearanceMode: ThemeMode;
  setAppearanceMode: (mode: ThemeMode) => boolean;
  customThemes: ReadonlyArray<ThemeDefinition>;
  initialAppearance: ThemeAppearance;
  refreshTheme: () => void;
  isImportOpen: boolean;
  onImportOpenChange: (open: boolean) => void;
  themeHalves: ThemeHalves | null;
  setThemeHalf: (
    appearance: ThemeAppearance,
    themeId: string | null,
  ) => boolean;
}) {
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const environmentThemes = useEnvironmentThemeDefinitions();
  const [themeRemovalTarget, setThemeRemovalTarget] = useState<{
    theme: ThemeDefinition;
    collectionThemes: ReadonlyArray<ThemeDefinition>;
  } | null>(null);
  const [isThemeRemovalOpen, setIsThemeRemovalOpen] = useState(false);
  const [themeIdsToRemove, setThemeIdsToRemove] = useState<
    ReadonlyArray<string>
  >([]);
  const themeIdsToRemoveSet = new Set(themeIdsToRemove);
  const removeDialogTheme = themeRemovalTarget?.theme;
  const removeDialogCollectionThemes =
    themeRemovalTarget?.collectionThemes ?? [];
  const canRemoveCollection = removeDialogCollectionThemes.length > 1;
  const removeDialogCollectionLabel =
    removeDialogTheme?.collection?.label ?? removeDialogTheme?.label;

  const notifyThemeSaveFailure = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Couldn’t save theme selection",
        description: "Try again.",
      }),
    );
  };

  const notifyThemeRemovalFailure = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Couldn’t remove theme",
        description: "Try again.",
      }),
    );
  };

  const persistTheme = (nextTheme: string) => {
    const didSave = setTheme(nextTheme);
    if (!didSave) notifyThemeSaveFailure();
    return didSave;
  };

  const handleRemoveTheme = (
    customTheme: ThemeDefinition,
    collectionThemes: ReadonlyArray<ThemeDefinition>,
  ) => {
    setThemeRemovalTarget({ theme: customTheme, collectionThemes });
    setThemeIdsToRemove(collectionThemes.length > 1 ? [] : [customTheme.id]);
    setIsThemeRemovalOpen(true);
  };

  const handleConfirmRemoveTheme = () => {
    if (!themeRemovalTarget) return;
    const removedIds = new Set(themeIdsToRemove);
    if (removedIds.size === 0) return;
    const removesBase = removedIds.has(getThemeDefinition(theme)?.id ?? "");
    // Captured raw before persistTheme clears the mix: a half naming a
    // published theme whose set has not streamed in yet is pruned from the
    // `themeHalves` prop, and rebuilding from that would drop it.
    const storedHalves = readThemeHalvesRaw();
    if (
      removesBase &&
      !persistTheme(appearanceMode === "system" ? "system" : appearanceMode)
    ) {
      return;
    }
    for (const appearance of ["light", "dark"] as const) {
      const half = storedHalves[appearance];
      if (half === undefined) continue;
      const next =
        half && removedIds.has(half) ? null : removesBase ? half : undefined;
      if (next !== undefined && !setThemeHalf(appearance, next)) {
        notifyThemeRemovalFailure();
        return;
      }
    }
    try {
      removeCustomThemes([...removedIds]);
    } catch {
      notifyThemeRemovalFailure();
      return;
    }
    setIsThemeRemovalOpen(false);
  };

  const baseCardId = getThemeDefinition(theme)?.id ?? null;
  const lightOwner = themeHalves?.light ?? baseCardId;
  const darkOwner = themeHalves?.dark ?? baseCardId;

  const assignHalf = (appearance: ThemeAppearance, cardId: string | null) => {
    const otherAppearance = appearance === "light" ? "dark" : "light";
    // Picking the default over a themed base cannot be stored as a half:
    // the base would still own that appearance. Convert the base into an
    // explicit half on the other side so this side falls back to default.
    if (cardId === null && baseCardId !== null) {
      // Read raw, before persistTheme clears the mix: the other half may
      // name a published theme that has not streamed in yet, and falling
      // back to the base would silently rewrite it.
      const otherOwner = readThemeHalvesRaw()[otherAppearance] ?? baseCardId;
      if (
        !persistTheme(appearanceMode === "system" ? "system" : appearanceMode)
      )
        return;
      if (!setThemeHalf(otherAppearance, otherOwner)) {
        setTheme(theme);
        notifyThemeSaveFailure();
      }
      return;
    }
    if (!setThemeHalf(appearance, cardId)) {
      notifyThemeSaveFailure();
    }
  };

  const activeThemeForAppearance =
    getThemeDefinition(
      (initialAppearance === "light" ? lightOwner : darkOwner) ?? "",
    ) ?? null;

  const cardDefById = (id: string | null): ThemeCardDefinition => {
    if (id === null) return STANDARD_THEME_CARDS[0]!;
    const definition = getThemeDefinition(id);
    return definition
      ? getThemeCardDefinition(definition)
      : STANDARD_THEME_CARDS[0]!;
  };

  const pickColors = (id: string | null, appearance: ThemeAppearance) => {
    const card = cardDefById(id);
    return previewColorsOf(card, appearance) ?? card.previews[0]!.colors;
  };

  const setMode = (mode: ThemeMode) => {
    if (!setAppearanceMode(mode)) notifyThemeSaveFailure();
  };

  const handlePairPick = (cardId: string | null) => (mode: ThemeMode) => {
    if (mode === "system") return;
    assignHalf(mode, cardId);
  };

  const pickedModesFor = (cardId: string | null): ThemeMode[] => {
    const rings: ThemeMode[] = [];
    if (lightOwner === cardId) rings.push("light");
    if (darkOwner === cardId) rings.push("dark");
    return rings;
  };

  const wireframeColors = (appearance: ThemeAppearance) =>
    pickColors(appearance === "light" ? lightOwner : darkOwner, appearance);

  const renderWireframe = (mode: ThemeMode) => (
    <ThemeWireframe
      className="h-[8.75rem]"
      panes={
        mode === "system"
          ? [
              { clip: "left", colors: wireframeColors("light") },
              { clip: "right", colors: wireframeColors("dark") },
            ]
          : [{ colors: wireframeColors(mode === "dark" ? "dark" : "light") }]
      }
    />
  );

  const renderModeTiles = () => (
    <div
      aria-label="Appearance mode"
      className="grid w-full grid-cols-3 gap-3"
      role="group"
    >
      {(["system", "light", "dark"] as const).map((mode) => {
        const isActive = appearanceMode === mode;
        return (
          <button
            aria-label={
              mode === "system"
                ? "Follow the system appearance"
                : `Use ${mode} mode`
            }
            aria-pressed={isActive}
            className={cn(
              "flex cursor-pointer flex-col items-stretch gap-1.5 rounded-xl border bg-card p-2 outline-none transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-(--focus-outline-color)",
              isActive ? "border-foreground" : "border-border hover:bg-accent",
            )}
            key={mode}
            onClick={() => setMode(mode)}
            type="button"
          >
            {renderWireframe(mode)}
            <span
              className={cn(
                "flex items-center justify-center text-xs font-medium",
                isActive ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {mode === "system"
                ? "System"
                : mode === "light"
                  ? "Light"
                  : "Dark"}
            </span>
          </button>
        );
      })}
    </div>
  );

  const customThemeCollections = [
    ...customThemes
      .reduce((groups, customTheme) => {
        const groupId = customTheme.collection
          ? `collection:${customTheme.collection.id}`
          : `theme:${customTheme.id}`;
        const group = groups.get(groupId);
        if (group) group.push(customTheme);
        else groups.set(groupId, [customTheme]);
        return groups;
      }, new Map<string, ThemeDefinition[]>())
      .entries(),
  ];

  const renderPairGrid = () => (
    <div
      className="grid w-full gap-2"
      style={{
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
      }}
    >
      {STANDARD_THEME_CARDS.map((standardTheme) => (
        <ThemeLibraryCard
          activeModes={pickedModesFor(null)}
          isActive={false}
          key={standardTheme.id}
          onDuplicate={() =>
            openThemeEditor({
              editingThemeId: null,
              seedThemeId: null,
              seedName: `${standardTheme.label} copy`,
              initialAppearance,
            })
          }
          onUse={() =>
            persistTheme(
              appearanceMode === "system" ? "system" : appearanceMode,
            )
          }
          onUseMode={handlePairPick(null)}
          theme={standardTheme}
        />
      ))}
      {MAINTAINER_THEMES.map((maintainerTheme) => {
        const card = getThemeCardDefinition(maintainerTheme);
        return (
          <ThemeLibraryCard
            activeModes={pickedModesFor(maintainerTheme.id)}
            isActive={false}
            key={maintainerTheme.id}
            onDuplicate={() =>
              openThemeEditor({
                editingThemeId: null,
                seedThemeId: maintainerTheme.id,
                seedName: `${maintainerTheme.label} copy`,
                initialAppearance,
              })
            }
            onUse={() => persistTheme(maintainerTheme.id)}
            onUseMode={handlePairPick(maintainerTheme.id)}
            theme={card}
          />
        );
      })}
      {environmentThemes
        .filter(
          // A saved theme with the same id wins resolution, so its card is
          // the one that must show; rendering both would also collide keys.
          (environmentTheme) =>
            !customThemes.some((theme) => theme.id === environmentTheme.id),
        )
        .map((environmentTheme) => (
          <ThemeLibraryCard
            activeModes={pickedModesFor(environmentTheme.id)}
            isActive={false}
            key={environmentTheme.id}
            onDuplicate={() =>
              openThemeEditor({
                editingThemeId: null,
                seedThemeId: environmentTheme.id,
                seedName: `${environmentTheme.label} copy`,
                initialAppearance,
              })
            }
            onUse={() => {
              const half = singleAppearanceOf(environmentTheme);
              if (half === null) persistTheme(environmentTheme.id);
              else assignHalf(half, environmentTheme.id);
            }}
            onUseMode={handlePairPick(environmentTheme.id)}
            theme={getThemeCardDefinition(environmentTheme)}
          />
        ))}
      {customThemeCollections.map(([collectionId, themes]) => (
        <CustomThemeCollectionCard
          activeModesFor={pickedModesFor}
          key={collectionId}
          onDownload={(customTheme) =>
            saveMade(
              `${customTheme.id}.json`,
              "application/json",
              serializeThemeFile(customTheme),
            ).catch((error: unknown) =>
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Could not export theme",
                  description:
                    error instanceof Error
                      ? error.message
                      : "An error occurred while saving.",
                }),
              ),
            )
          }
          onDuplicate={(customTheme) =>
            openThemeEditor({
              editingThemeId: null,
              seedThemeId: customTheme.id,
              seedName: `${customTheme.label} copy`,
              initialAppearance,
            })
          }
          onEdit={(customTheme) =>
            openThemeEditor({
              editingThemeId: customTheme.id,
              seedThemeId: null,
              seedName: null,
              initialAppearance,
            })
          }
          onRemove={(customTheme) => handleRemoveTheme(customTheme, themes)}
          onUse={(customTheme) => {
            const modes = getThemeModes(customTheme);
            if (modes.length === 1) assignHalf(modes[0]!, customTheme.id);
            else persistTheme(customTheme.id);
          }}
          onUseMode={(customTheme, mode) =>
            handlePairPick(customTheme.id)(mode)
          }
          themes={themes}
        />
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      <OutlineHeading level={2} look={4}>
        {searchableSetting("color-scheme").title}
      </OutlineHeading>
      {renderModeTiles()}
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3 pt-5">
        <OutlineHeading level={2} look={4}>
          {searchableSetting("theme").title}
        </OutlineHeading>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            size="sm"
            label="Create theme"
            icon={<PaintbrushIcon className="size-3.5" />}
            onClick={() =>
              openThemeEditor({
                editingThemeId: null,
                seedThemeId: activeThemeForAppearance?.id ?? null,
                seedName: null,
                initialAppearance,
              })
            }
          />
          <Button
            size="sm"
            label="Add theme"
            icon={<PlusIcon className="size-3.5" />}
            onClick={() => onImportOpenChange(true)}
          />
        </div>
      </div>
      {renderPairGrid()}
      <ThemeImportDialog
        onImportedMany={(importedThemes, { updated }) => {
          if (updated) refreshTheme();
          const verb = updated ? "updated" : "added";
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title:
                importedThemes.length === 1
                  ? `${importedThemes[0]!.label} ${verb}`
                  : `${importedThemes.length} themes ${verb}`,
              description: importedThemes
                .map((imported) => imported.label)
                .join(", "),
            }),
          );
        }}
        onImported={(importedTheme) => {
          const modes = getThemeModes(importedTheme);
          if (modes.length === 1) {
            assignHalf(modes[0]!, importedTheme.id);
            toastManager.add(
              stackedThreadToast({
                type: "success",
                title: `${importedTheme.label} added`,
                description: `It’s now your ${modes[0]!} theme.`,
              }),
            );
            return true;
          }
          if (!persistTheme(importedTheme.id)) return false;
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: `${importedTheme.label} added`,
              description: "It’s now active.",
            }),
          );
          return true;
        }}
        onOpenChange={onImportOpenChange}
        open={isImportOpen}
      />
      {canRemoveCollection ? (
        <Dialog
          isOpen={isThemeRemovalOpen}
          onOpenChange={setIsThemeRemovalOpen}
          width={520}
        >
          <DialogHeader
            title={`Remove themes from “${removeDialogCollectionLabel}”?`}
            subtitle="Select the variants you want to remove. You can restore them by importing the extension again."
            onOpenChange={setIsThemeRemovalOpen}
          />
          <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto py-4 sm:grid-cols-2">
            {removeDialogCollectionThemes.map((customTheme) => {
              const checked = themeIdsToRemoveSet.has(customTheme.id);
              const card = getThemeCardDefinition(customTheme);
              const toggle = (shouldRemove: boolean) =>
                setThemeIdsToRemove((current) =>
                  shouldRemove
                    ? [...current, customTheme.id]
                    : current.filter((themeId) => themeId !== customTheme.id),
                );
              return (
                <div
                  className={cn(
                    "relative flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border p-3 transition-colors",
                    checked
                      ? "border-foreground bg-accent"
                      : "border-border hover:bg-accent",
                  )}
                  key={customTheme.id}
                  onClick={() => toggle(!checked)}
                >
                  <span
                    className="absolute right-2 top-2"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <CheckboxInput
                      label={`Remove ${customTheme.label}`}
                      isLabelHidden
                      value={checked}
                      onChange={toggle}
                    />
                  </span>
                  <span className="flex min-h-12 items-center justify-center gap-1">
                    {card.previews.map((preview) => (
                      <span
                        className="flex size-11 shrink-0 items-center justify-center"
                        key={preview.mode}
                      >
                        <span className="flex scale-75">
                          <ThemePreviewCircle
                            colors={preview.colors}
                            mode={preview.mode}
                          />
                        </span>
                      </span>
                    ))}
                  </span>
                  <Text weight="medium" maxLines={1}>
                    {customTheme.label}
                  </Text>
                </div>
              );
            })}
          </div>
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button
              variant="ghost"
              label="Cancel"
              onClick={() => setIsThemeRemovalOpen(false)}
            />
            <Button
              variant="destructive"
              isDisabled={themeIdsToRemove.length === 0}
              label={`Remove selected${themeIdsToRemove.length > 0 ? ` (${themeIdsToRemove.length})` : ""}`}
              onClick={handleConfirmRemoveTheme}
            />
          </div>
        </Dialog>
      ) : (
        <AlertDialog
          isOpen={isThemeRemovalOpen}
          onOpenChange={setIsThemeRemovalOpen}
          title={`Remove “${removeDialogTheme?.label ?? ""}”?`}
          description="You can bring it back anytime by importing its JSON file."
          actionLabel="Remove theme"
          onAction={handleConfirmRemoveTheme}
        />
      )}
    </div>
  );
}
