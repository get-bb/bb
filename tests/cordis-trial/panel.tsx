import type { Context, Component } from "cordis";
import { defineAppPlugin, slots, observable } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { useObserve } from "@get-bb/plugin-sdk/next/react";
import { keepAwake } from "bb-plugin-keep-awake/configuration.js";
import { createSettingsModel } from "bb-plugin-keep-awake/model.js";
type Model = ReturnType<typeof createSettingsModel>;
type Remote = Parameters<typeof createSettingsModel>[1] & {
  getConfiguration(): Parameters<typeof createSettingsModel>[0];
};

declare module "cordis" {
  interface Context {
    configuration: Remote;
    model: Model;
  }
}

export const settings = {
  inject: ["configuration"],
  apply(ctx) {
    const service = ctx.configuration;
    ctx.provide(
      "model",
      createSettingsModel(service.getConfiguration(), service),
    );
  },
} satisfies Component.Object<void>;

function Toggle({ model }: { model: Model }) {
  const status = useObserve(model);
  if (!status.view) return null;
  return (
    <button
      aria-pressed={status.view.enabled}
      onClick={() =>
        model.updateConfiguration((view) => ({
          ...view,
          enabled: !view.enabled,
        }))
      }
    >
      Keep awake
    </button>
  );
}

export function mountPanel(app: Context, signal: AbortSignal) {
  const visible = observable<Model | undefined>(undefined);
  const binding = app.inject(["model"], (ctx) => {
    visible.set(ctx.model);
    ctx.effect(() => () => visible.set(undefined));
  });
  const mount = defineAppPlugin({
    inject: { slots },
    remotes: { keepAwake },
    apply(ctx) {
      signal.throwIfAborted();
      const release = app.provide("configuration", ctx.remote.keepAwake);
      signal.addEventListener("abort", () => void release(), { once: true });
      ctx.slots.register(settingsSection, {
        id: "trial",
        component: function Panel() {
          const model = useObserve(visible);
          return model ? <Toggle model={model} /> : null;
        },
      });
    },
  });
  return { mount, binding };
}
