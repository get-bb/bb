// The old view of what an app entry adds, and bb's SDK. For plugins that ship with bb.
import {
  loadPluginApp as load,
  mountPluginContentScripts as mountScripts,
  type CapturedPluginApp,
  type LoadPluginAppOptions,
  type RenderedSlot,
  type RenderSlotOptions as NativeRenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type {
  BbContext,
  SidebarThreadsState,
  ThreadRowMetadataRegistration,
} from "@get-bb/plugin-sdk/internal/plain-names";
import type { AppPlugin } from "../../app.js";
import type { LoadedApp as PublicLoadedApp } from "../../testing/app.js";
import { nativeViewOptions, renderWith } from "../../testing/render.js";
import type { AnyFake } from "../../testing/start.js";

export * from "@get-bb/plugin-sdk/testing/app";

/** Everything that an app entry added, in the shape of the old API. */
export type LoadedApp = PublicLoadedApp &
  Omit<CapturedPluginApp, "threadRowMetadata"> & {
    threadRowMetadata: readonly ThreadRowMetadataRegistration<unknown>[];
  };
type AppModule = { default: AppPlugin };
/** Apply an app entry with a test runtime, to read or render what it adds. */
export const loadPluginApp = load as unknown as (
  source: AppPlugin | AppModule | (() => Promise<AppPlugin | AppModule>),
  options?: LoadPluginAppOptions,
) => Promise<LoadedApp>;

/** Start what the entry adds outside of React, such as its effects. */
export const mountPluginContentScripts = mountScripts as unknown as (
  app: LoadedApp,
  options: Parameters<typeof mountScripts>[1],
) => ReturnType<typeof mountScripts>;

export interface RenderSlotOptions extends Omit<
  NativeRenderSlotOptions,
  "context" | "sidebarThreads"
> {
  /** What `useBbContext` returns. A field you leave out is null. */
  context?: Partial<BbContext>;
  /** What `useSidebarThreads` returns. Without it: ready, and empty. */
  sidebarThreads?: Partial<SidebarThreadsState>;
  /** Stand-ins for the services that the view uses. */
  services?: readonly AnyFake[];
}

/** Like `renderSlot` in `@get-bb/plugin/testing/app`, for what `loadPluginApp` here returns. */
export function renderSlot<Props extends object>(
  registration: Parameters<typeof renderWith<Props>>[0],
  props: NoInfer<Props>,
  {
    services = [],
    context,
    sidebarThreads,
    ...options
  }: RenderSlotOptions = {},
): RenderedSlot & { settled(): Promise<void> } {
  return renderWith<Props>(registration, props, services, {
    ...options,
    ...nativeViewOptions({ context, sidebarThreads }),
  });
}
