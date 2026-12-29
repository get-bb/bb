import type {
  AppCommandContext,
  AppCommandContextKey,
  AppKeybinding,
} from "@bb/domain";

export {
  appShortcutMatchesQuery,
  formatAppShortcut,
  formatAppShortcutAria,
  presentAppShortcut,
  type AppShortcutPresentation,
} from "@bb/client-core";

export function browserPlatform(): string {
  return typeof navigator === "undefined" ? "" : navigator.platform;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    target.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

export function isTypeaheadKeyboardTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('[role="menu"], [role="menubar"], [role="listbox"]') !== null
  );
}

function isAppCommandContextActive(
  binding: Pick<AppKeybinding, "command">,
  context: AppCommandContext,
  pluginPageId: string | null,
  key: AppCommandContextKey,
): boolean {
  if (key !== "pluginPage") return context[key];
  return (
    pluginPageId !== null &&
    binding.command.startsWith(`plugin:${pluginPageId}/`)
  );
}

export function isAppCommandWhenSatisfied(
  binding: Pick<AppKeybinding, "command" | "when">,
  context: AppCommandContext,
  pluginPageId: string | null,
): boolean {
  return binding.when.all.every((key) =>
    isAppCommandContextActive(binding, context, pluginPageId, key),
  );
}

export function matchesAppCommandContext(
  binding: Pick<AppKeybinding, "command" | "when">,
  context: AppCommandContext,
  pluginPageId: string | null,
): boolean {
  return (
    isAppCommandWhenSatisfied(binding, context, pluginPageId) &&
    binding.when.none.every(
      (key) => !isAppCommandContextActive(binding, context, pluginPageId, key),
    )
  );
}
