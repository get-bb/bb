import {
  createFakePluginHost,
  experimental_makePanelController,
  makeMessageDispatchHookContext,
  type CreateFakePluginHostOptions,
  type FakePluginBehaviorDrivers,
  type FakePluginInspectionState,
  type FakePluginRegistrations,
} from "@get-bb/plugin-sdk/testing";
import type {
  BbPluginApi,
  ExperimentalPanelController,
} from "@get-bb/plugin-sdk";
import type {
  ComposerApi,
  DispatchContext,
} from "@get-bb/plugin-sdk/internal/graph-types";
import {
  withPlainNames,
  withPreviewNames,
  type Plain,
} from "@get-bb/plugin-sdk/internal/plain-names";
import type { StorageApi } from "../core.js";
import { plainView } from "../internal/plain-view.js";
import type { ServerPlugin } from "../server.js";
import {
  startPlugin as start,
  type AnyFake,
  type StartedPlugin as Started,
} from "./start.js";

export { fakeService, type FakeService } from "./start.js";
export {
  makeHostResponse,
  makePluginAgentConfigurationContext as makeAgentConfigurationContext,
  makeQueueEntry,
  makeThreadResponse,
  makeTurnFailedEvent,
  experimental_createDescendantPipe as createDescendantPipe,
  experimental_createProcessLifeline as createProcessLifeline,
  experimental_makePanelController as makePanelController,
  experimental_scanPublicSdkOnly as scanPublicSdkOnly,
  experimental_trackChildProcesses as trackChildProcesses,
  PluginContextStaleError,
  type ExperimentalChildProcessTracker as ChildProcessTracker,
  type ExperimentalDescendantPipe as DescendantPipe,
  type ExperimentalLifelineHolder as LifelineHolder,
  type ExperimentalProcessLifeline as ProcessLifeline,
  type FakeAgentToolRecord,
  type FakeCliRecord,
  type FakeHttpRouteRecord,
  type FakeLogEntry,
  type FakeLogLevel,
  type FakeRealtimeSignal,
  type FakeScheduleRecord,
  type FakeServiceRecord,
  type PublicSdkOnlyScan,
  type PublicSdkOnlyScanOptions,
  type PublicSdkOnlyViolation,
} from "@get-bb/plugin-sdk/testing";

/** What bb adds to the input of an action, for a test that runs one itself. */
export interface ActionContext {
  panel: ExperimentalPanelController;
  /** Only the actions of a composer and of a message get one. */
  composer: ComposerApi | null;
}
/** The panel records what it is asked to do, and there is no composer, unless you pass them. */
export function makeActionContext(
  context: Partial<ActionContext> = {},
): ActionContext {
  return {
    panel: context.panel ?? experimental_makePanelController(),
    composer: context.composer ?? null,
  };
}
/** What a listener of `threads/beforeDispatch` gets. */
export const makeDispatchContext = (
  context: Partial<DispatchContext> = {},
): DispatchContext =>
  withPlainNames(
    makeMessageDispatchHookContext(withPreviewNames(context, ["submission"])),
  );

type Behavior = Plain<FakePluginBehaviorDrivers>;
type Inspection = Plain<FakePluginInspectionState>;
type CallOptions = NonNullable<
  Parameters<FakePluginBehaviorDrivers["callRpc"]>[2]
>;
type RequestInitOf = NonNullable<
  Parameters<FakePluginBehaviorDrivers["fetchHttp"]>[2]
>;
export interface FakeHostOptions extends Pick<
  Plain<CreateFakePluginHostOptions>,
  | "agentSkillIds"
  | "appUrl"
  | "dataDir"
  | "declaredIconNames"
  | "experiments"
  | "loopbackBaseUrl"
  | "pluginId"
  | "settings"
> {}
/** Do what a person, an agent or bb would do. */
export interface FakeHostBehavior extends Omit<
  Behavior,
  "callRpc" | "emitThreadEvent" | "fetchHttp"
> {
  /** Call a method by its name on the wire. `started.service(Contract)` is typed. */
  callRpc(
    method: string,
    input?: unknown,
    options?: Plain<CallOptions>,
  ): Promise<unknown>;
  fetchHttp(
    method: string,
    path: string,
    init?: Plain<RequestInitOf>,
  ): Promise<Response>;
}
/** What the plugin did and what it added. */
export interface FakeHostInspection extends Omit<
  Inspection,
  "hostRpcCalls" | "registrations" | "sdk"
> {
  readonly registrations: Pick<
    FakePluginRegistrations,
    "agentTools" | "cli" | "httpRoutes" | "schedules" | "services"
  >;
}
/** What `renderSlot` needs from the fake of an app service. */
export interface ServedInApp {
  readonly key: string;
  readonly model: object;
}
/** A machine service is faked as its callers see it: the machine id comes first. */
type Fake<S extends Service> = string extends keyof S["members"]
  ? object
  : S["on"] extends "host"
    ? Client<S>
    : Implementation<S>;

const run = async (_label: string, work: () => unknown) => work();

function serve(
  { service }: GraphProvider,
  { handlers }: GraphPublication,
  invalidated: Served["invalidated"],
): Served {
  return {
    handlers: Object.fromEntries(
      Object.entries(handlers).map(([method, handle]) => [
        method,
        (input: unknown) =>
          handle(input, {
            plugin: service.id.split("/")[0]!,
            user: null,
            thread: null,
            signal: new AbortController().signal,
          }),
      ]),
    ),
    invalidated,
  };
}

const apis = new WeakMap<FakeHost, BbPluginApi>();

/** Pass it to `startPlugin`, to prepare its storage or to look at what a plugin did. */
export function createFakeHost(options: FakeHostOptions = {}): FakeHost {
  const { bb, harness } = createFakePluginHost(
    withPreviewNames(options, ["declaredIconNames"]),
  );
  const { behavior, inspection, lifecycle } = harness;
  const { callRpc, fetchHttp } = behavior;
  const host: FakeHost = {
    pluginId: bb.pluginId,
    storage: {
      kv: bb.storage.kv,
      sqlite: () => bb.storage.database(),
      migrate: (database, statements) =>
        bb.storage.migrate(database, statements),
      directory: () => bb.storage.experimental_directory(),
    },
    behavior: Object.assign(plainView({ ...behavior }), {
      callRpc: (method, input, call) =>
        callRpc(
          method,
          input,
          withPreviewNames(call ?? {}, ["caller", "user"]),
        ),
      fetchHttp: (method, path, init) =>
        fetchHttp(method, path, withPreviewNames(init ?? {}, ["caller"])),
    } satisfies Partial<FakeHostBehavior>),
    inspection: plainView(inspection),
    install: () => lifecycle.install(),
    dispose: () => lifecycle.dispose(),
  };
  apis.set(host, bb);
  return host;
}

export interface StartedPlugin extends Started {
  /** The bb it runs in. */
  readonly host: FakeHost;
}
/**
 * Apply a server entry to a fake bb. Services the entry injects come from
 * `services`, and otherwise from that bb.
 */
export async function startPlugin(
  definition: ServerPlugin,
  {
    host = createFakeHost(),
    services = [],
    settings = {},
  }: {
    /** Defaults to a new one. */
    host?: FakeHost;
    services?: readonly AnyFake[];
    settings?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Promise<StartedPlugin> {
  const bb = apis.get(host);
  if (!bb) throw new Error("startPlugin needs a host from createFakeHost");
  const started = await start(definition, { bb, services, settings });
  return Object.assign(started, { host });
}
