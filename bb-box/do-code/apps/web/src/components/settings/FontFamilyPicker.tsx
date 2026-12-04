import { Selector } from "@astryxdesign/core/Selector";
import { useEffect, useSyncExternalStore } from "react";
import {
  isMonospaceFamily,
  queryInstalledFontFamilies,
} from "../../appearanceFonts";
import { stackedThreadToast, toastManager } from "~/toasts";

const DEFAULT_FONT_VALUE = "__default__";

function supportsFontEnumeration(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as { queryLocalFonts?: unknown }).queryLocalFonts ===
      "function"
  );
}

type FontEnumerationState =
  | { readonly status: "unknown" }
  | { readonly status: "granted"; readonly families: readonly string[] }
  | { readonly status: "unavailable" };

let enumerationState: FontEnumerationState = supportsFontEnumeration()
  ? { status: "unknown" }
  : { status: "unavailable" };
const enumerationListeners = new Set<() => void>();

function subscribeToEnumeration(listener: () => void): () => void {
  enumerationListeners.add(listener);
  return () => enumerationListeners.delete(listener);
}

function readEnumerationState(): FontEnumerationState {
  return enumerationState;
}

let enumerationLoad: Promise<void> | null = null;

/** Query installed fonts; call from a user gesture (the permission prompt needs one). */
export function discoverInstalledFonts(): void {
  if (enumerationState.status !== "unknown" || enumerationLoad !== null) return;
  enumerationLoad = queryInstalledFontFamilies().then((result) => {
    enumerationState =
      result.status === "granted"
        ? { status: "granted", families: result.families }
        : { status: "unavailable" };
    enumerationLoad = null;
    for (const listener of enumerationListeners) listener();
  });
}

let grantedProbeStarted = false;

/**
 * A browser that granted once reports "granted" on later visits: no user
 * gesture is needed then.
 */
function probeAlreadyGrantedPermission(): void {
  if (grantedProbeStarted || enumerationState.status !== "unknown") return;
  grantedProbeStarted = true;
  const permissions =
    typeof navigator !== "undefined" ? navigator.permissions : undefined;
  if (typeof permissions?.query !== "function") return;
  permissions.query({ name: "local-fonts" as PermissionName }).then(
    (status) => {
      if (status.state === "granted") discoverInstalledFonts();
    },
    () => {},
  );
}

export function useFontEnumeration(): FontEnumerationState {
  useEffect(probeAlreadyGrantedPermission, []);
  return useSyncExternalStore(subscribeToEnumeration, readEnumerationState);
}

/** The installed font families, each shown in its own face, with a search field. */
export function FontFamilyPicker({
  ariaLabel,
  defaultFamily,
  selectedFamily,
  requireMonospace = false,
  onSelect,
}: {
  ariaLabel: string;
  defaultFamily: string;
  selectedFamily: string;
  requireMonospace?: boolean;
  onSelect: (family: string) => void;
}) {
  const enumeration = useFontEnumeration();
  const families = enumeration.status === "granted" ? enumeration.families : [];
  const selectedValue =
    selectedFamily.length === 0 ? DEFAULT_FONT_VALUE : selectedFamily;
  const options = [
    { value: DEFAULT_FONT_VALUE, label: defaultFamily },
    ...families
      .filter((family) => family !== defaultFamily || selectedFamily === family)
      .map((family) => ({ value: family, label: family })),
  ];

  const handlePick = (value: string) => {
    if (
      value !== DEFAULT_FONT_VALUE &&
      requireMonospace &&
      !isMonospaceFamily(value)
    ) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `"${value}" isn't monospace`,
          description:
            "Code and terminal need a fixed-width font, so the current font was kept.",
        }),
      );
      return;
    }
    onSelect(value === DEFAULT_FONT_VALUE ? "" : value);
  };

  return (
    <Selector
      presentation="adaptive"
      size="sm"
      label={ariaLabel}
      isLabelHidden
      width="100%"
      hasSearch
      searchPlaceholder="Search fonts…"
      emptySearchText="No fonts found."
      value={selectedValue}
      options={options}
      renderOption={(option) => (
        <span className="flex w-full min-w-0 items-center justify-between gap-2">
          <span
            className="min-w-0 truncate"
            style={{
              fontFamily:
                option.value === DEFAULT_FONT_VALUE
                  ? defaultFamily
                  : option.value,
            }}
          >
            {option.label}
          </span>
          {option.value === DEFAULT_FONT_VALUE ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              default
            </span>
          ) : null}
        </span>
      )}
      renderValue={(option) => option.label}
      onChange={handlePick}
    />
  );
}
