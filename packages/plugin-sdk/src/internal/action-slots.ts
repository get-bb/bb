import type {
  PluginAppBuilder,
  PluginMessageActionRegistration,
} from "../app-contract.js";
import type {
  MessageActionRegistration,
  NewThreadPanelActionRegistration,
} from "../slot-contracts.js";
import { withPlainNames } from "./preview-names.js";
import { requireFunction } from "./composer-customization-validation.js";
import { activeComposer } from "./composer-api.js";

export function registerPanelAction(
  slots: PluginAppBuilder["slots"],
  { id, title, icon, layout, component, run }: NewThreadPanelActionRegistration,
) {
  if (run !== undefined) requireFunction("slots.register", "run", run);
  slots.experimental_newThreadPanelAction({
    id,
    title,
    icon,
    layout,
    component,
    ...(run === undefined
      ? {}
      : {
          run: ({ projectId, panel }) => run({ projectId, panel }),
        }),
  });
}
export function registerMessageAction(
  slots: PluginAppBuilder["slots"],
  registration: MessageActionRegistration<unknown>,
) {
  slots.messageAction<unknown>(nativeMessageAction(registration));
}
export function nativeMessageAction({
  id,
  title,
  icon,
  placement,
  surfaces,
  group,
  order,
  useData,
  item,
  selectionItem,
  run,
}: MessageActionRegistration<unknown>): PluginMessageActionRegistration<unknown> {
  for (const [name, value] of Object.entries({
    useData,
    item,
    selectionItem,
    run,
  })) {
    if (value !== undefined) requireFunction("slots.register", name, value);
  }
  return {
    id,
    title,
    icon,
    experimental_surfaces: surfaces,
    experimental_group: group,
    experimental_placement: placement,
    experimental_order: order,
    ...(useData === undefined
      ? {}
      : {
          experimental_useData: function useActionData({ threadId }) {
            return useData({ threadId });
          },
        }),
    ...(item === undefined
      ? {}
      : {
          experimental_item: ({
            message,
            requestEdit,
            data,
            panel,
            composer,
          }) =>
            item({
              message: withPlainNames(message),
              requestEdit,
              data,
              panel,
              composer: activeComposer(composer),
            }),
        }),
    ...(selectionItem === undefined
      ? {}
      : {
          experimental_selectionItem: ({
            message,
            requestEdit,
            data,
            panel,
            composer,
            selection,
          }) =>
            selectionItem({
              message: withPlainNames(message),
              requestEdit,
              data,
              panel,
              composer: activeComposer(composer),
              selection,
            }),
        }),
    ...(run === undefined
      ? {}
      : {
          run: ({ threadId, message, selectedText, composer, panel }) =>
            run({
              threadId,
              message: withPlainNames(message),
              selectedText,
              composer: activeComposer(composer),
              panel,
            }),
        }),
  };
}
