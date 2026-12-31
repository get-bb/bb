import {
  loadPluginApp as load,
  mountPluginContentScripts,
  type CapturedPluginApp,
  type ContentScriptTestMountOptions,
  type ComposerLog as NativeComposerLog,
  type MountedPluginContentScripts,
  type PluginAppSource,
  type RenderedSlot as NativeRenderedSlot,
  type RenderedSlotBehaviorDrivers,
  type RenderedSlotInspectionState,
  type RenderedSlotLifecycleControls,
  type RenderSlotOptions as NativeRenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type {
  InteractionProps,
  Interaction,
  Navigation,
  ComposerSubmitOptions,
} from "@get-bb/plugin-sdk/internal/graph-types";
import type { ComposeOptions } from "@get-bb/plugin-sdk/internal/plain-names";
import {
  withPreviewNames,
  type BbContext,
  type FileOpenOptions,
  type FilePreviewOptions,
  type LiveFileTarget,
  type Plain,
  type SidebarThreadsState,
  type Snapshot,
} from "@get-bb/plugin-sdk/internal/plain-names";
import {
  slotTarget,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import type {
  ExperimentalEnvironment,
  ExperimentalThreadStorageFile,
} from "@get-bb/plugin-sdk";
import type { RenderResult } from "@testing-library/react";
import type { ComponentType } from "react";
import type { AppPlugin, SlotNames, SlotProps } from "../app.js";
import type { SlotData } from "../bb-only/app.js";
import type {
  Client,
  NativeSlot,
  ReplaceablePart,
  ReplacementProps,
  Service,
} from "../contract.js";
import { plainCopy, plainView } from "../internal/plain-view.js";
import { nativeViewOptions, renderWith } from "./render.js";
import type { AnyFake } from "./start.js";

export {
  installTestPluginRuntime,
  type RenderedSlotLifecycleControls,
  type SidebarNavigationCall,
  type TestConversationOutlines,
  type TestThreadActionsResolver,
  type TestThreadBulkActionsResolver,
  type ExperimentalThreadRequestCall as ThreadRequestCall,
} from "@get-bb/plugin-sdk/testing/app";

declare const loaded: unique symbol;
/** An app entry that a test applied. Read what it added with `addedTo`. */
export interface LoadedApp {
  readonly [loaded]: true;
}
type AppModule = { default: AppPlugin };
type AppSource = AppPlugin | AppModule | (() => Promise<AppPlugin | AppModule>);
type PartsIn<S> = {
  [
    K in keyof S as S[K] extends (...args: never[]) => unknown ? K : never
  ]: S[K];
};
/** A stand-in for one of bb's own services in an app entry. */
export interface CoreFake {
  readonly id: string;
  readonly model: object;
}
/**
 * Stand in for one of bb's own services, such as `Projects` or `Navigate`, as an
 * app entry sees it. A test only has to fill in what the entry uses. A hook or a
 * component that you leave out works as it does without the stand-in.
 */
export function fakeInApp<S extends Service>(
  { id }: S,
  model: Partial<Client<S, "app"> & PartsIn<S>>,
): CoreFake {
  return {
    id,
    model: new Proxy(model, {
      get(target, key) {
        if (key in target || typeof key !== "string" || key === "then")
          return Reflect.get(target, key) as unknown;
        throw new Error(`The fake "${id}" has no "${key}"`);
      },
    }),
  };
}
export interface LoadPluginAppOptions {
  /** Left out: the owner of the first service that the entry provides. */
  pluginId?: string;
  /** Stand-ins for bb's own services. */
  core?: readonly CoreFake[];
  /** IDs of `optional` services that are not available. Left out: all of them are. */
  without?: readonly string[];
  /** Whether bb runs in its desktop app, where a person can add servers. */
  hasServers?: boolean;
}
/** Apply an app entry with a test runtime, to read or render what it adds. */
export async function loadPluginApp(
  source: AppSource,
  { core = [], ...options }: LoadPluginAppOptions = {},
): Promise<LoadedApp> {
  return (await load(source as unknown as PluginAppSource, {
    ...options,
    coreFakes: new Map(core.map(({ id, model }) => [id, model])),
  })) as unknown as LoadedApp;
}
const captured = (app: LoadedApp) => app as unknown as CapturedPluginApp;

type EntryOf<Add> = Add extends {
  (entry: infer A): unknown;
  (entry: infer B): unknown;
}
  ? A | B
  : never;
/** An entry as the plugin wrote it, for a slot of bb's own or of a plugin. */
export type Added<S extends Service, K extends keyof S["members"]> =
  S["members"][K] extends NativeSlot<infer Add>
    ? EntryOf<Add>
    : {
        id: string;
        component: ComponentType<
          S["members"][K] extends { readonly replaceable: ReplaceablePart }
            ? ReplacementProps<SlotProps<S, K>>
            : SlotProps<S, K>
        >;
        /** What the entry says about itself, when the slot carries data. */
        data: SlotData<S, K>;
      };
/** What a loaded app adds to a slot, in the order it did. Pass an entry with a component to `renderSlot`. */
export function addedTo<S extends Service, const K extends SlotNames<S>>(
  app: LoadedApp,
  service: S,
  slot: K,
): Added<S, K>[] {
  const { id, core } = service as unknown as GraphService;
  if (core) {
    const entries = Reflect.get(app, "coreEntries") as {
      slot: string;
      entry: object;
    }[];
    return entries
      .filter((item) => item.slot === `${id}.${slot}`)
      .map(({ entry }) => entry) as Added<S, K>[];
  }
  const target = slotTarget(service as unknown as GraphService, slot);
  const items = Reflect.get(app, "appSlots") as {
    kind: string;
    target?: string;
  }[];
  return items.filter(
    (item) => item.kind === "contribution" && item.target === target,
  ) as never;
}
/** How a loaded app shows an interaction, to pass to `renderSlot`. */
export function rendererOf<D extends Interaction>(
  app: LoadedApp,
  interaction: D,
): { component: ComponentType<InteractionProps<D>> } {
  const found = captured(app).pendingInteractions.find(
    ({ id }) => id === interaction.id,
  );
  if (!found) throw new Error(`This app does not render "${interaction.id}"`);
  return found as unknown as {
    component: ComponentType<InteractionProps<D>>;
  };
}

export interface StartedEffects {
  readonly inspection: Plain<MountedPluginContentScripts["inspection"]>;
  /** End the effects, and run their cleanups in reverse order. */
  stop(): Promise<void>;
}
/** Run what the entry passed to `ctx.effect`, as bb does when the entry goes live. */
export async function startEffects(
  app: LoadedApp,
  options: Plain<
    Omit<ContentScriptTestMountOptions, "omitExperimentalThreadRowStatus">
  >,
): Promise<StartedEffects> {
  const { inspection, lifecycle } = await mountPluginContentScripts(
    captured(app),
    withPreviewNames(options, [
      "copyToClipboard",
    ]) as ContentScriptTestMountOptions,
  );
  return {
    inspection: plainView(inspection),
    stop: () => lifecycle.dispose(),
  };
}

const previewOptions = [
  "commandShortcuts",
  "copyToClipboard",
  "fixedTabTarget",
  "panel",
  "panelTabs",
] as const;
type PlainOptions = Plain<NativeRenderSlotOptions>;
export interface RenderSlotOptions extends Omit<
  PlainOptions,
  | "appContext"
  | "appServices"
  | "canOpenFileExternally"
  | "context"
  | "environments"
  | "filePreview"
  | "openFileExternally"
  | "openFilePreview"
  | "rpc"
  | "rpcContract"
  | "sdk"
  | "sidebarThreads"
  | "threadStorageFiles"
  | "threads"
> {
  /** What `Workspace.usePlace` returns. A field you leave out is null. */
  context?: Partial<BbContext>;
  /** What `ThreadsView.useSidebar` returns. Without it: ready, and empty. */
  sidebarThreads?: Partial<SidebarThreadsState>;
  /** Stand-ins for the services that the view uses. */
  services?: readonly AnyFake[];
  /** What `Workspace.useEnvironment` returns, by ID. An ID you leave out is not found. */
  environments?: Readonly<Record<string, Snapshot<ExperimentalEnvironment>>>;
  /** What `ThreadsView.useStorageFiles` returns, by thread ID. */
  threadStorageFiles?: Readonly<
    Record<string, Snapshot<readonly ExperimentalThreadStorageFile[]>>
  >;
  /** Whether bb opens the file, as its navigation answers. */
  openFilePreview?: (options: FilePreviewOptions) => boolean;
  openFileExternally?: (options: FileOpenOptions) => boolean;
  /** What `Navigate.useCanOpenFile` returns. */
  canOpenFileExternally?: (target: LiveFileTarget) => boolean;
  /** What `FilePreview` shows for a file. */
  filePreview?: (
    target: LiveFileTarget,
  ) => ReturnType<NonNullable<PlainOptions["filePreview"]>>;
}
export type RenderedBehavior = Omit<
  Plain<RenderedSlotBehaviorDrivers>,
  "invalidateRpc"
>;
type Args<K extends keyof Navigation> = Parameters<Navigation[K]>;
/** What a view asked `Navigate` or `Composer` to open. */
export type NavigateCall =
  | { method: "toThread"; threadId: string; options?: Args<"toThread">[1] }
  | { method: "toProject"; projectId: string }
  | {
      method: "toPluginPanel";
      path: string;
      options?: Args<"toPluginPanel">[1];
    }
  | { method: "toCompose"; options?: ComposeOptions }
  | { method: "openUrl"; url: string }
  | { method: "openFilePreview"; options: FilePreviewOptions }
  | { method: "openFileExternally"; options: FileOpenOptions }
  | { method: "openTerminal"; options: Args<"openTerminal">[0] }
  | { method: "toPluginManagement"; pluginId: string }
  | { method: "toSettings"; target?: Args<"toSettings">[0] };
/** What a view wrote in the message box. */
export type ComposerLog = Omit<NativeComposerLog, "submits"> & {
  /** Every `submit` that the view ran, in order. */
  readonly submits: readonly ComposerSubmitOptions[];
};
export type RenderedInspection = Omit<
  Plain<RenderedSlotInspectionState>,
  "composer" | "navigateCalls" | "rpcCalls" | "sdkCalls" | "sidebarActionCalls"
> & {
  readonly navigateCalls: readonly NavigateCall[];
  readonly composer: ComposerLog;
};
export interface RenderedSlot
  extends RenderResult, RenderedBehavior, RenderedInspection {
  readonly behavior: RenderedBehavior;
  readonly inspection: RenderedInspection;
  readonly lifecycle: RenderedSlotLifecycleControls;
  /** Waits until the view has read again after a refresh of a fake. */
  settled(): Promise<void>;
}

const oldSnapshots = (
  snapshots: Readonly<Record<string, Snapshot<unknown>>>,
  field: string,
) =>
  Object.fromEntries(
    Object.entries(snapshots).map(([id, { status, data, error }]) => [
      id,
      {
        status,
        [field]: status === "ready" ? data : null,
        ...(error && { errorMessage: error.message }),
      },
    ]),
  ) as never;
/** With the target of a file under bb's own names, for a callback of a test. */
const plainFile =
  <T extends object, R>(callback: (options: T) => R) =>
  (options: object) =>
    callback(plainTarget(options) as T);
function plainTarget(value: object): object {
  const target: unknown = Reflect.get(value, "target");
  return typeof target === "object" && target !== null
    ? { ...value, target: plainView({ ...target }) }
    : plainView({ ...value });
}

/**
 * Render an entry that `addedTo` returned. Calls to a plugin's service are
 * answered by `services`: pass `fakeService(Contract, {…})` for each one the
 * view uses. Refreshing the fake makes the view read again.
 */
export function renderSlot<Props extends object>(
  entry: {
    component: ComponentType<Props>;
    usePageTitle?: (props: Props) => unknown;
  },
  props: NoInfer<Props>,
  {
    services = [],
    context,
    environments,
    sidebarThreads,
    threadStorageFiles,
    canOpenFileExternally,
    filePreview,
    openFileExternally,
    openFilePreview,
    ...options
  }: RenderSlotOptions = {},
): RenderedSlot {
  const slot = renderWith<Props>(entry, props, services, {
    ...(withPreviewNames(options, previewOptions) as NativeRenderSlotOptions),
    ...nativeViewOptions({ context, sidebarThreads }),
    ...(environments && {
      environments: oldSnapshots(environments, "environment"),
    }),
    ...(threadStorageFiles && {
      threadStorageFiles: oldSnapshots(threadStorageFiles, "files"),
    }),
    ...(canOpenFileExternally && {
      canOpenFileExternally: plainFile(canOpenFileExternally),
    }),
    ...(filePreview && { filePreview: plainFile(filePreview) }),
    ...(openFileExternally && {
      openFileExternally: plainFile(openFileExternally),
    }),
    ...(openFilePreview && { openFilePreview: plainFile(openFilePreview) }),
  });
  plainView(slot.behavior);
  const { composer, navigateCalls } = plainView(slot.inspection);
  const plain = {
    navigateCalls: { get: () => plainCopy(navigateCalls) },
    composer: {
      value: Object.create(composer, {
        submits: { get: () => plainCopy(composer.submits) },
      }) as object,
    },
  };
  Object.defineProperties(slot.inspection, plain);
  Object.defineProperties(slot, plain);
  return plainView<NativeRenderedSlot>(slot) as unknown as RenderedSlot;
}
