import type {
  ComposerCustomization as NativeCustomization,
  ExperimentalComposerCommandRegistration,
  PluginComposerApi,
  ComposerPlusMenuItem,
} from "@get-bb/plugin-sdk";
import type {
  ComposerTarget,
  ComposerCommandRegistration,
  ComposerCustomization,
} from "../slot-contracts.js";
import { requireFunction } from "./composer-customization-validation.js";

export function composerTarget(api: PluginComposerApi): ComposerTarget {
  return {
    get key() {
      return api.key;
    },
    get scope() {
      return api.scope;
    },
    get draft() {
      return api.draft;
    },
    get isEmpty() {
      return api.isEmpty;
    },
    get isSubmittingBlocked() {
      return api.isSubmittingBlocked;
    },
    submit: (options) => api.submit(options),
    replace: (next) => api.replace(next),
    insert: (...args) => api.insert(...args),
    focus: () => api.focus(),
    openPopup: (id) => api.experimental_openPopup(id),
    closePopup: () => api.experimental_closePopup(),
  };
}

function onComposer<R>(action: (input: { composer: ComposerTarget }) => R) {
  return ({ composer }: { composer: PluginComposerApi }) =>
    action({ composer: composerTarget(composer) });
}

export function composerCommand({
  run,
  isAvailable,
  ...fields
}: ComposerCommandRegistration): ExperimentalComposerCommandRegistration {
  requireFunction("slots.register", "run", run);
  if (isAvailable !== undefined)
    requireFunction("slots.register", "isAvailable", isAvailable);
  return {
    ...fields,
    run: onComposer(run),
    ...(isAvailable === undefined
      ? {}
      : { isAvailable: onComposer(isAvailable) }),
  };
}

type Menu = NonNullable<ComposerCustomization["plusMenu"]>;
const isList: (input: unknown) => input is readonly unknown[] = Array.isArray;
function menu(items: Menu): readonly ComposerPlusMenuItem[] {
  if (!isList(items)) return items;
  return items.map((item) => {
    const { disabled, run, ...row } = item ?? {};
    return {
      ...row,
      ...(disabled === undefined
        ? {}
        : {
            disabled:
              typeof disabled === "function"
                ? (api: PluginComposerApi) => disabled(composerTarget(api))
                : disabled,
          }),
      run: typeof run === "function" ? onComposer(run) : run,
    };
  });
}

export function composerCustomization({
  plusMenu,
  sendMenu,
  popups,
  ...fields
}: ComposerCustomization): NativeCustomization {
  return {
    ...fields,
    ...(plusMenu === undefined ? {} : { plusMenu: menu(plusMenu) }),
    ...(sendMenu === undefined ? {} : { sendMenu: menu(sendMenu) }),
    ...(popups === undefined ? {} : { experimental_popups: popups }),
  };
}
