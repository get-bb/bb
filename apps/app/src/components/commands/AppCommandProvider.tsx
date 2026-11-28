import {
  BB_DESKTOP_BROWSER_MAX_SHORTCUTS,
  isBrowserShortcutCommand,
  resolveBbDesktopBrowserShortcut,
  type BbDesktopBrowserShortcuts,
} from "@bb/desktop-contract";
import { isImeComposing } from "@bb/shared-ui/lib/ime-keyboard";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  defaultAppSettings,
  isAppKeybindingAvailableForClient,
  keyboardPlatform,
  isMacKeyboardPlatform,
  matchesAppShortcut,
  type AppCommandContext,
  type AppCommandContextKey,
  type KeyboardCommandId,
  type AppShortcut,
} from "@bb/domain";
import { usePluginCommandBindings } from "@/hooks/usePluginCommandBindings";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import {
  browserPlatform,
  isAppCommandWhenSatisfied,
  isEditableKeyboardTarget,
  isTypeaheadKeyboardTarget,
  matchesAppCommandContext,
  presentAppShortcut,
  type AppShortcutPresentation,
} from "@/lib/app-keybindings";

interface AppCommandInvocation {
  target: EventTarget | null;
}

type AppCommandHandler = (invocation: AppCommandInvocation) => boolean;

interface AppCommandHandlerRegistration {
  handler: AppCommandHandler;
  isAvailable: (invocation: AppCommandInvocation) => boolean;
  priority: number;
  sequence: number;
}

interface AppCommandProviderValue {
  dispatch: (command: KeyboardCommandId, target: EventTarget | null) => boolean;
  getShortcut: (command: KeyboardCommandId) => AppShortcut | null;
  getShortcutCommand: (
    event: KeyboardEvent,
    commands: readonly KeyboardCommandId[],
  ) => KeyboardCommandId | null;
  handleKeyboardEvent: (event: KeyboardEvent) => boolean;
  isCommandAvailable: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
  notifyAvailabilityChanged: () => void;
  registerContext: (
    key: AppCommandContextKey,
    source: symbol,
    active: boolean,
  ) => void;
  registerFocusedPluginPage: (source: symbol, pluginId: string) => () => void;
  registerHandler: (
    command: KeyboardCommandId,
    registration: Omit<AppCommandHandlerRegistration, "sequence">,
  ) => () => void;
  subscribeToAvailability: (listener: () => void) => () => void;
}

const AppCommandContextValue = createContext<AppCommandProviderValue | null>(
  null,
);
const AppCommandModifierHeldContext = createContext(false);

const SHORTCUT_HINT_HOLD_DELAY_MS = 700;

const EMPTY_CONTEXT: AppCommandContext = {
  mainSurface: false,
  modalOpen: false,
  editableFocus: false,
  terminalFocus: false,
  browserFocus: false,
  modelPickerOpen: false,
  questionOpen: false,
  questionFocus: false,
  promptAvailable: false,
  pluginPage: false,
  settingsPage: false,
  splitActive: false,
  webSurface: false,
  macPlatform: false,
  windowsPlatform: false,
  linuxPlatform: false,
};

const OPEN_MODAL_SELECTOR = [
  '[aria-modal="true"]:not([inert]):not([inert] *):not([data-state="closed"])',
  '[role="dialog"][data-state="open"]:not([inert]):not([inert] *)',
].join(", ");

function hasOpenModal(): boolean {
  return document.querySelector(OPEN_MODAL_SELECTOR) !== null;
}

const MODAL_ELEMENT_SELECTOR = '[aria-modal="true"], [role="dialog"]';

function containsModal(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.matches(MODAL_ELEMENT_SELECTOR) ||
      node.querySelector(MODAL_ELEMENT_SELECTOR) !== null)
  );
}

function affectsModal(mutation: MutationRecord): boolean {
  if (mutation.type === "childList") {
    return (
      Array.from(mutation.addedNodes).some(containsModal) ||
      Array.from(mutation.removedNodes).some(containsModal)
    );
  }
  return (
    mutation.attributeName === "aria-modal" ||
    (mutation.attributeName === "role" && mutation.oldValue === "dialog") ||
    containsModal(mutation.target)
  );
}

export function AppCommandProvider({ children }: { children: ReactNode }) {
  const systemConfig = useSystemConfig();
  const { keybindings, defaults: defaultKeybindings } =
    usePluginCommandBindings();
  const showKeyboardHints =
    systemConfig.data?.generalSettings?.showKeyboardHints ??
    defaultAppSettings.showKeyboardHints;
  const isDesktop = getBbDesktopInfo() !== null;
  const [isShortcutHintModifierHeld, setIsShortcutHintModifierHeld] =
    useState(false);
  const modifierHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const shortcutHintModifierHeldRef = useRef(false);
  const keybindingsRef = useRef(keybindings);
  const focusedPluginPagesRef = useRef(new Map<symbol, string>());
  const handlersRef = useRef(
    new Map<KeyboardCommandId, Map<symbol, AppCommandHandlerRegistration>>(),
  );
  const activeContextsRef = useRef(
    new Map<AppCommandContextKey, Set<symbol>>(),
  );
  const sequenceRef = useRef(0);
  const availabilityListenersRef = useRef(new Set<() => void>());
  const attemptedEventsRef = useRef(new WeakSet<KeyboardEvent>());

  useEffect(() => {
    if (!showKeyboardHints) return;
    const isMac = isMacKeyboardPlatform(browserPlatform());
    const isShortcutHintModifier = (key: string) =>
      key === "Control" || (isMac && key === "Meta");
    const clearModifierHold = () => {
      if (modifierHoldTimerRef.current !== null) {
        clearTimeout(modifierHoldTimerRef.current);
        modifierHoldTimerRef.current = null;
      }
      shortcutHintModifierHeldRef.current = false;
      setIsShortcutHintModifierHeld(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isShortcutHintModifier(event.key)) {
        if (!shortcutHintModifierHeldRef.current) {
          clearModifierHold();
        }
        return;
      }
      if (
        modifierHoldTimerRef.current !== null ||
        shortcutHintModifierHeldRef.current
      ) {
        return;
      }
      const otherModifierHeld =
        event.shiftKey ||
        event.altKey ||
        (event.key === "Meta" ? event.ctrlKey : event.metaKey);
      if (otherModifierHeld) {
        clearModifierHold();
        return;
      }
      modifierHoldTimerRef.current = setTimeout(() => {
        modifierHoldTimerRef.current = null;
        shortcutHintModifierHeldRef.current = true;
        setIsShortcutHintModifierHeld(true);
      }, SHORTCUT_HINT_HOLD_DELAY_MS);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !(isMac && event.metaKey)) clearModifierHold();
    };
    const handleBlur = () => clearModifierHold();

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);
    return () => {
      clearModifierHold();
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlur);
    };
  }, [showKeyboardHints]);

  const subscribeToAvailability = useCallback<
    AppCommandProviderValue["subscribeToAvailability"]
  >((listener) => {
    const listeners = availabilityListenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const notifyAvailabilityChanged = useCallback(() => {
    for (const listener of availabilityListenersRef.current) listener();
  }, []);

  useEffect(() => {
    keybindingsRef.current = keybindings;
    notifyAvailabilityChanged();
  }, [keybindings, notifyAvailabilityChanged]);

  const registerHandler = useCallback<
    AppCommandProviderValue["registerHandler"]
  >(
    (command, registration) => {
      const token = Symbol(command);
      const registrations = handlersRef.current.get(command) ?? new Map();
      sequenceRef.current += 1;
      registrations.set(token, {
        ...registration,
        sequence: sequenceRef.current,
      });
      handlersRef.current.set(command, registrations);
      notifyAvailabilityChanged();
      return () => {
        registrations.delete(token);
        if (registrations.size === 0) {
          handlersRef.current.delete(command);
        }
        notifyAvailabilityChanged();
      };
    },
    [notifyAvailabilityChanged],
  );

  const registerContext = useCallback<
    AppCommandProviderValue["registerContext"]
  >(
    (key, source, active) => {
      const sources = activeContextsRef.current.get(key) ?? new Set<symbol>();
      if (active) {
        sources.add(source);
        activeContextsRef.current.set(key, sources);
      } else {
        sources.delete(source);
        if (sources.size === 0) {
          activeContextsRef.current.delete(key);
        }
      }
      if (key === "splitActive") {
        getBbDesktopInfo()?.setSplitNavigationEnabled?.(sources.size > 0);
      }
      notifyAvailabilityChanged();
    },
    [notifyAvailabilityChanged],
  );

  const registerFocusedPluginPage = useCallback<
    AppCommandProviderValue["registerFocusedPluginPage"]
  >(
    (source, pluginId) => {
      const pages = focusedPluginPagesRef.current;
      pages.set(source, pluginId);
      notifyAvailabilityChanged();
      return () => {
        pages.delete(source);
        notifyAvailabilityChanged();
      };
    },
    [notifyAvailabilityChanged],
  );

  const focusedPluginPageId = useCallback((): string | null => {
    let pluginId: string | null = null;
    for (const candidate of focusedPluginPagesRef.current.values()) {
      pluginId = candidate;
    }
    return pluginId;
  }, []);

  const dispatch = useCallback(
    (command: KeyboardCommandId, target: EventTarget | null): boolean => {
      const registrations = handlersRef.current.get(command);
      if (!registrations) return false;
      const ordered = [...registrations.values()].sort(
        (left, right) =>
          right.priority - left.priority || right.sequence - left.sequence,
      );
      for (const registration of ordered) {
        if (!registration.isAvailable({ target })) continue;
        if (registration.handler({ target })) return true;
      }
      return false;
    },
    [],
  );

  const currentContext = useCallback(
    (target: EventTarget | null): AppCommandContext => {
      const next = { ...EMPTY_CONTEXT };
      next.mainSurface = true;
      next.modalOpen = hasOpenModal();
      next.editableFocus =
        isEditableKeyboardTarget(target) || isTypeaheadKeyboardTarget(target);
      next.terminalFocus =
        target instanceof HTMLElement &&
        target.closest("[data-app-terminal]") !== null;
      next.browserFocus =
        target instanceof HTMLElement &&
        target.closest("[data-app-browser]") !== null;
      next.questionFocus =
        target instanceof HTMLElement &&
        target.closest("[data-question-form]") !== null;
      next.webSurface = !isDesktop;
      next.macPlatform = keyboardPlatform(browserPlatform()) === "mac";
      next.windowsPlatform = keyboardPlatform(browserPlatform()) === "windows";
      next.linuxPlatform = keyboardPlatform(browserPlatform()) === "linux";
      for (const key of activeContextsRef.current.keys()) {
        next[key] = true;
      }
      return next;
    },
    [isDesktop],
  );

  const hasAvailableHandler = useCallback(
    (command: KeyboardCommandId, target: EventTarget | null): boolean => {
      const registrations = handlersRef.current.get(command);
      return (
        registrations !== undefined &&
        [...registrations.values()].some((registration) =>
          registration.isAvailable({ target }),
        )
      );
    },
    [],
  );

  const readBrowserShortcuts = useCallback((): BbDesktopBrowserShortcuts => {
    const context = {
      ...currentContext(null),
      browserFocus: true,
      editableFocus: true,
      terminalFocus: false,
    };
    if (context.modalOpen) return [];
    const platform = browserPlatform();
    const shortcuts = keybindingsRef.current
      .filter((binding) => {
        const { shortcut } = binding;
        return (
          (shortcut.mod || shortcut.control || shortcut.meta) &&
          isAppKeybindingAvailableForClient(binding, { isDesktop, platform }) &&
          matchesAppCommandContext(binding, context, null)
        );
      })
      .slice(-BB_DESKTOP_BROWSER_MAX_SHORTCUTS)
      .map(({ command, shortcut }) => ({
        command:
          isBrowserShortcutCommand(command) &&
          hasAvailableHandler(command, null)
            ? command
            : null,
        shortcut,
      }));
    return shortcuts.some((binding) => binding.command !== null)
      ? shortcuts
      : [];
  }, [currentContext, hasAvailableHandler, isDesktop]);

  const isCommandAvailable = useCallback(
    (command: KeyboardCommandId, target: EventTarget | null): boolean => {
      if (!hasAvailableHandler(command, target)) return false;
      const applicable = defaultKeybindings.filter(
        (binding) =>
          binding.command === command &&
          isAppKeybindingAvailableForClient(binding, {
            isDesktop,
            platform: browserPlatform(),
          }),
      );
      if (applicable.length === 0) return false;
      const context = currentContext(target);
      return applicable.some((binding) =>
        isAppCommandWhenSatisfied(binding, context, focusedPluginPageId()),
      );
    },
    [
      currentContext,
      defaultKeybindings,
      focusedPluginPageId,
      hasAvailableHandler,
      isDesktop,
    ],
  );

  const getShortcut = useCallback(
    (command: KeyboardCommandId): AppShortcut | null => {
      let binding;
      for (let index = keybindings.length - 1; index >= 0; index -= 1) {
        const candidate = keybindings[index];
        if (
          candidate?.command === command &&
          isAppKeybindingAvailableForClient(candidate, {
            isDesktop,
            platform: browserPlatform(),
          })
        ) {
          binding = candidate;
          break;
        }
      }
      return binding?.shortcut ?? null;
    },
    [isDesktop, keybindings],
  );

  const getShortcutCommand = useCallback(
    (
      event: KeyboardEvent,
      commands: readonly KeyboardCommandId[],
    ): KeyboardCommandId | null => {
      if (event.defaultPrevented || isImeComposing(event) || event.repeat) {
        return null;
      }
      const isMac = isMacKeyboardPlatform(browserPlatform());
      for (let index = keybindings.length - 1; index >= 0; index -= 1) {
        const candidate = keybindings[index];
        if (
          candidate &&
          commands.includes(candidate.command) &&
          isAppKeybindingAvailableForClient(candidate, {
            isDesktop,
            platform: browserPlatform(),
          }) &&
          matchesAppShortcut(event, candidate.shortcut, isMac)
        ) {
          return candidate.command;
        }
      }
      return null;
    },
    [isDesktop, keybindings],
  );

  const handleKeyboardEvent = useCallback(
    (event: KeyboardEvent): boolean => {
      if (event.defaultPrevented || isImeComposing(event) || event.repeat) {
        return false;
      }
      if (attemptedEventsRef.current.has(event)) return false;
      attemptedEventsRef.current.add(event);
      const bindings = keybindingsRef.current;
      let context: AppCommandContext | null = null;
      const isMac = isMacKeyboardPlatform(browserPlatform());
      for (let index = bindings.length - 1; index >= 0; index -= 1) {
        const binding = bindings[index];
        if (!binding) continue;
        if (
          !isAppKeybindingAvailableForClient(binding, {
            isDesktop,
            platform: browserPlatform(),
          })
        ) {
          continue;
        }
        if (!matchesAppShortcut(event, binding.shortcut, isMac)) continue;
        if (context === null) context = currentContext(event.target);
        if (
          !matchesAppCommandContext(binding, context, focusedPluginPageId())
        ) {
          continue;
        }
        if (!dispatch(binding.command, event.target)) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      return false;
    },
    [currentContext, dispatch, focusedPluginPageId, isDesktop],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      handleKeyboardEvent(event);
    };
    const handlePaneNavigation = (event: KeyboardEvent) => {
      if (
        getShortcutCommand(event, [
          "panel.previousTab",
          "panel.nextTab",
          "panel.previousNewTabItem",
          "panel.nextNewTabItem",
          ...PANE_DIRECTION_APP_COMMAND_IDS,
          "pane.focus.previous",
          "pane.focus.next",
        ]) !== null
      ) {
        handleKeyboardEvent(event);
      }
    };
    window.addEventListener("keydown", handlePaneNavigation, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handlePaneNavigation, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [getShortcutCommand, handleKeyboardEvent]);

  useEffect(() => {
    const desktop = getBbDesktopInfo();
    if (!desktop?.setBrowserShortcuts) return;
    let last = "[]";
    let scheduled = false;
    let disposed = false;
    const publish = () => {
      scheduled = false;
      if (disposed) return;
      const bindings = readBrowserShortcuts();
      const serialized = JSON.stringify(bindings);
      if (last === serialized) return;
      last = serialized;
      desktop.setBrowserShortcuts?.(bindings);
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(publish);
    };
    let modalOpen = hasOpenModal();
    const observer = new MutationObserver((mutations) => {
      if (!mutations.some(affectsModal)) return;
      const next = hasOpenModal();
      if (next === modalOpen) return;
      modalOpen = next;
      schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["aria-modal", "role", "data-state", "inert"],
    });
    const unsubscribe = subscribeToAvailability(schedule);
    publish();
    return () => {
      disposed = true;
      observer.disconnect();
      unsubscribe();
      if (last !== "[]") desktop.setBrowserShortcuts?.([]);
    };
  }, [readBrowserShortcuts, subscribeToAvailability]);

  useEffect(() => {
    const desktop = getBbDesktopInfo();
    const unsubscribeApp = desktop?.onAppCommand?.((command) =>
      dispatch(command, null),
    );
    const unsubscribeBrowser = desktop?.onBrowserShortcut?.(
      ({ command, input }) => {
        if (
          resolveBbDesktopBrowserShortcut(
            input,
            browserPlatform(),
            readBrowserShortcuts(),
          ) !== command
        )
          return;
        if (dispatch(command, null)) notifyAvailabilityChanged();
      },
    );
    return () => {
      unsubscribeApp?.();
      unsubscribeBrowser?.();
    };
  }, [dispatch, notifyAvailabilityChanged, readBrowserShortcuts]);

  const value = useMemo<AppCommandProviderValue>(
    () => ({
      dispatch,
      getShortcut,
      getShortcutCommand,
      handleKeyboardEvent,
      isCommandAvailable,
      notifyAvailabilityChanged,
      registerContext,
      registerFocusedPluginPage,
      registerHandler,
      subscribeToAvailability,
    }),
    [
      dispatch,
      getShortcut,
      getShortcutCommand,
      handleKeyboardEvent,
      isCommandAvailable,
      notifyAvailabilityChanged,
      registerContext,
      registerFocusedPluginPage,
      registerHandler,
      subscribeToAvailability,
    ],
  );

  return (
    <AppCommandContextValue.Provider value={value}>
      <AppCommandModifierHeldContext.Provider
        value={isShortcutHintModifierHeld}
      >
        {children}
      </AppCommandModifierHeldContext.Provider>
    </AppCommandContextValue.Provider>
  );
}

export function useAppCommandHandler(
  command: KeyboardCommandId,
  handler: AppCommandHandler,
  priority = 0,
  enabled = true,
  isAvailable?: (invocation: AppCommandInvocation) => boolean,
): void {
  const commands = useMemo(() => [command], [command]);
  useIndexedAppCommandHandlers(
    commands,
    (_index, invocation) => handler(invocation),
    priority,
    enabled,
    isAvailable === undefined
      ? undefined
      : (_index, invocation) => isAvailable(invocation),
  );
}

export function useIndexedAppCommandHandlers(
  commands: readonly KeyboardCommandId[],
  handler: (index: number, invocation: AppCommandInvocation) => boolean,
  priority = 0,
  enabled = true,
  isAvailable?: (index: number, invocation: AppCommandInvocation) => boolean,
): void {
  const context = useContext(AppCommandContextValue);
  const registerHandler = context?.registerHandler;
  const notifyAvailabilityChanged = context?.notifyAvailabilityChanged;
  const handlerRef = useRef(handler);
  const isAvailableRef = useRef(isAvailable);
  useLayoutEffect(() => {
    handlerRef.current = handler;
    if (isAvailableRef.current !== isAvailable) {
      isAvailableRef.current = isAvailable;
      notifyAvailabilityChanged?.();
    }
  }, [handler, isAvailable, notifyAvailabilityChanged]);
  useEffect(() => {
    if (!registerHandler || !enabled) return;
    const unregister = commands.map((command, index) =>
      registerHandler(command, {
        handler: (invocation) => handlerRef.current(index, invocation),
        isAvailable: (invocation) =>
          isAvailableRef.current?.(index, invocation) ?? true,
        priority,
      }),
    );
    return () => {
      unregister.forEach((dispose) => dispose());
    };
  }, [commands, enabled, priority, registerHandler]);
}

export function useAppCommandAvailabilityRefresh(): (() => void) | undefined {
  return useContext(AppCommandContextValue)?.notifyAvailabilityChanged;
}

export function useAppCommandKeyDispatch(): (event: KeyboardEvent) => boolean {
  const handleKeyboardEvent = useContext(
    AppCommandContextValue,
  )?.handleKeyboardEvent;
  return useCallback(
    (event: KeyboardEvent) => handleKeyboardEvent?.(event) ?? false,
    [handleKeyboardEvent],
  );
}

export interface AppCommandRunner {
  dispatch: (command: KeyboardCommandId, target: EventTarget | null) => boolean;
  getShortcutCommand: AppCommandProviderValue["getShortcutCommand"];
  isCommandAvailable: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
}

export function useAppCommandRunner(): AppCommandRunner {
  const value = useContext(AppCommandContextValue);
  return useMemo(
    () => ({
      dispatch: (command, target) => value?.dispatch(command, target) ?? false,
      getShortcutCommand: (event, commands) =>
        value?.getShortcutCommand(event, commands) ?? null,
      isCommandAvailable: (command, target) =>
        value?.isCommandAvailable(command, target) ?? false,
    }),
    [value],
  );
}

function subscribeToNothing(): () => void {
  return () => {};
}

export function useIsAppCommandAvailable(command: KeyboardCommandId): boolean {
  const value = useContext(AppCommandContextValue);
  return useSyncExternalStore(
    value?.subscribeToAvailability ?? subscribeToNothing,
    () => value?.isCommandAvailable(command, null) ?? false,
  );
}

export function useAppCommandContext(
  key: AppCommandContextKey,
  active: boolean,
): void {
  const registerContext = useContext(AppCommandContextValue)?.registerContext;
  const sourceRef = useRef(Symbol(key));
  useEffect(() => {
    if (!registerContext) return;
    const source = sourceRef.current;
    registerContext(key, source, active);
    return () => registerContext(key, source, false);
  }, [active, key, registerContext]);
}

export function useAppCommandFocusedPluginPage(
  pluginId: string,
  focused: boolean,
): void {
  const registerFocusedPluginPage = useContext(
    AppCommandContextValue,
  )?.registerFocusedPluginPage;
  useEffect(() => {
    if (!registerFocusedPluginPage || !focused) return;
    return registerFocusedPluginPage(Symbol(pluginId), pluginId);
  }, [focused, pluginId, registerFocusedPluginPage]);
}

export function useAppCommandShortcut(
  command: KeyboardCommandId,
): AppShortcutPresentation | null {
  const value = useContext(AppCommandContextValue);
  return useMemo(() => {
    const shortcut = value?.getShortcut(command);
    if (!shortcut) return null;
    return presentAppShortcut(shortcut, browserPlatform());
  }, [command, value]);
}

export function useIsAppCommandModifierHeld(): boolean {
  return useContext(AppCommandModifierHeldContext);
}

export function useAppCommandShortcuts<Command extends KeyboardCommandId>(
  commands: readonly Command[],
): ReadonlyMap<Command, AppShortcutPresentation> {
  const value = useContext(AppCommandContextValue);
  return useMemo(() => {
    const presentations = new Map<Command, AppShortcutPresentation>();
    const platform = browserPlatform();
    for (const command of commands) {
      const shortcut = value?.getShortcut(command);
      if (!shortcut) continue;
      presentations.set(command, presentAppShortcut(shortcut, platform));
    }
    return presentations;
  }, [commands, value]);
}
