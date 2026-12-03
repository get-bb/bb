// do-code: what DoCodePanels.tsx decides without the page or the app's state.

/**
 * Of the tabs a thread should have, those a person closed: each had a tab once (`seen`) and
 * has none now (`open`). A tab that is still to be opened for the first time is not among them,
 * and neither is one whose panel or plugin is gone, since that is not in `wanted` at all.
 */
export function closedTabsOf<Tab extends { readonly id: string }>(
  wanted: ReadonlyArray<Tab>,
  open: ReadonlySet<string>,
  seen: ReadonlySet<string>,
): Tab[] {
  return wanted.filter((tab) => seen.has(tab.id) && !open.has(tab.id));
}
