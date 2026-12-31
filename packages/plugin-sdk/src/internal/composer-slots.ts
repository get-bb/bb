import type {
  ComposerCustomization as NativeCustomization,
  ExperimentalComposerActionContext,
  ExperimentalComposerCommandRegistration,
  PluginComposerApi,
  ComposerPlusMenuItem,
} from "@get-bb/plugin-sdk";
import type {
  ComposerActionContext,
  ComposerCommandRegistration,
  ComposerCustomization,
} from "../slot-contracts.js";
import { composerApi } from "./composer-api.js";
import { requireFunction } from "./composer-customization-validation.js";

type Handling = Pick<ExperimentalComposerActionContext, "composer" | "panel">;
function onComposer<R>(action: (input: ComposerActionContext) => R) {
  return ({ composer, panel }: Handling) =>
    action({ composer: composerApi(composer), panel });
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
                ? (api: PluginComposerApi) => disabled(composerApi(api))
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
