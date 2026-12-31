import type { PluginComposerApi } from "@get-bb/plugin-sdk";
import type { ComposerApi, ComposerSubmitOptions } from "../slot-contracts.js";
import { withPreviewNames } from "./preview-names.js";

const nativeSubmit = (options: ComposerSubmitOptions) =>
  withPreviewNames(options, ["mode", "data"]);
const names = {
  key: "key",
  scope: "scope",
  layout: "layout",
  isRunning: "isRunning",
  isSubmitting: "isSubmitting",
  isSubmittingBlocked: "isSubmittingBlocked",
  submittingBlockedReason: "submittingBlockedReason",
  isEmpty: "isEmpty",
  attachmentCount: "attachmentCount",
  text: "text",
  draft: "draft",
  selection: "selection",
  replace: "replace",
  insert: "insert",
  focus: "focus",
  submit: "submit",
  setSelection: "setSelection",
  setTextEffect: "setTextEffect",
  setInputLock: "setInputLock",
  onSubmitted: "onSubmitted",
  openPopup: "experimental_openPopup",
  closePopup: "experimental_closePopup",
} as const satisfies Record<keyof ComposerApi, keyof PluginComposerApi>;

const made = new WeakMap<PluginComposerApi, ComposerApi>();

/** One composer with the names of this API. The same composer gives the same object. */
export function composerApi(native: PluginComposerApi): ComposerApi {
  const known = made.get(native);
  if (known) return known;
  const api = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(names).map(([name, from]) => [
        name,
        {
          enumerable: true,
          get: () => {
            if (name === "submit")
              return (options?: ComposerSubmitOptions) =>
                native.submit(options && nativeSubmit(options));
            const value: unknown = native[from];
            return typeof value === "function" ? value.bind(native) : value;
          },
        },
      ]),
    ),
  ) as ComposerApi;
  made.set(native, api);
  return api;
}
export const activeComposer = (native: PluginComposerApi | null) =>
  native === null ? null : composerApi(native);
