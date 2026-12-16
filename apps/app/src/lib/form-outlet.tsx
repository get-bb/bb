import { useLayoutEffect, useMemo, type ComponentType } from "react";
import { jsonValueSchema } from "@bb/domain";
import type { Contribution } from "@bb/plugin-runtime";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk";
import type { FormProps, FormAction } from "@get-bb/plugin/interaction-view";
import { usePluginId } from "@/components/plugin/plugin-context";
import { useQuestionFormHost } from "@/components/thread/user-questions/question-form-host-context";

type Register<T> = (handle: (key: T) => boolean) => () => void;
function bindKeys<T>(
  register: Register<T>,
  live: () => boolean,
  available: () => boolean,
) {
  let remove: (() => void) | undefined;
  function listen(handler: (key: T) => boolean) {
    if (!live()) throw Error("Form is not active");
    if (typeof handler !== "function") throw Error("Expected a form handler");
    remove?.();
    const unregister = register(
      (key) => remove === release && available() && handler(key) === true,
    );
    function release() {
      if (remove !== release) return;
      remove = undefined;
      unregister();
    }
    remove = release;
    return release;
  }
  return { listen, clear: () => remove?.() };
}

function bindForm(
  active: () => boolean,
  choice: Register<number>,
  action: Register<FormAction>,
) {
  let mounted = false,
    busy = false;
  const live = () => mounted && active();
  const available = () => live() && !busy;
  const choices = bindKeys(choice, live, available);
  const actions = bindKeys(action, live, available);
  return {
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        choices.clear();
        actions.clear();
      };
    },
    onChoice: choices.listen,
    onAction: actions.listen,
    async run(send: () => Promise<void>) {
      if (!available()) throw Error("Form is not active");
      busy = true;
      try {
        await send();
      } catch (error) {
        busy = false;
        throw error;
      }
    },
  };
}

type Props = PluginPendingInteractionProps & {
  item: Contribution;
  active: () => boolean;
};

export function FormOutlet(props: Props) {
  if (usePluginId() !== props.item.pluginId || !props.active()) return null;
  return <MountedForm {...props} />;
}

function MountedForm({ item, active, interaction, submit, cancel }: Props) {
  const {
    registerChoiceHandler,
    registerActionHandler,
    density,
    promptShownAbove,
    shortcuts,
    actionShortcuts,
  } = useQuestionFormHost();
  const bound = useMemo(
    () => bindForm(active, registerChoiceHandler, registerActionHandler),
    [active, registerChoiceHandler, registerActionHandler],
  );
  useLayoutEffect(() => bound.mount(), [bound]);
  const Component = item.component as ComponentType<FormProps>;
  return (
    <Component
      interaction={{
        ...interaction,
        payload: jsonValueSchema.parse(interaction.payload),
      }}
      density={density}
      promptShownAbove={promptShownAbove}
      shortcuts={
        new Map([...shortcuts].map(([index, value]) => [index, { ...value }]))
      }
      actionShortcuts={
        new Map(
          [...actionShortcuts].map(([action, value]) => [action, { ...value }]),
        )
      }
      onChoice={bound.onChoice}
      onAction={bound.onAction}
      submit={(value) => bound.run(() => submit(jsonValueSchema.parse(value)))}
      cancel={() => bound.run(cancel)}
    />
  );
}
