import type { BoundCall } from "../resources.js";
import type {
  Access,
  Plugins,
  PluginSettings,
  Skills,
  Theme,
  ThreadSections,
} from "./graph-types.js";
import { withPlainNames } from "./preview-names.js";
import { resourceId, type ResolveSdk } from "./resources.js";

type Method = (this: unknown, ...args: unknown[]) => unknown;
/** Calls of one part of the SDK. The part is looked up at each call, because it opens later than plugins start. */
function callsOf<Area extends object>(open: () => Area) {
  const invoke = async (name: keyof Area, args: unknown[]) => {
    const area = open();
    return Reflect.apply(area[name] as Method, area, args);
  };
  return {
    same: <N extends keyof Area>(name: N) =>
      ((...args: unknown[]) => invoke(name, args)) as Area[N],
    /** The same call, with the ID in front of the other options. */
    first: <N extends keyof Area, K extends string>(name: N, key: K) =>
      (async (id: string, options?: object) =>
        invoke(name, [
          { ...options, [key]: resourceId(id) },
        ])) as unknown as BoundCall<Area[N], K>,
  };
}

type V1Settings = Awaited<
  ReturnType<ReturnType<ResolveSdk>["plugins"]["getSettings"]>
>;
const plainSettings = ({ schema, ...settings }: V1Settings) => ({
  ...settings,
  schema: Object.fromEntries(
    Object.entries(schema).map(([key, field]) => [key, withPlainNames(field)]),
  ) as PluginSettings["schema"],
});

export function pluginCalls(resolve: ResolveSdk): Plugins {
  const api = () => resolve().plugins;
  const { same, first } = callsOf(api);
  const getSettings = first("getSettings", "pluginId");
  const updateSettings = first("updateSettings", "pluginId");
  const jobs = callsOf(() => api().installJobs);
  const updates = callsOf(() => api().experimental_updateJobs);
  const catalog = callsOf(() => api().catalog);
  const markets = callsOf(() => api().marketplaces);
  return {
    list: same("list"),
    enable: first("enable", "pluginId"),
    disable: first("disable", "pluginId"),
    reload: same("reload"),
    remove: first("remove", "pluginId"),
    getSettings: async (...args) => plainSettings(await getSettings(...args)),
    updateSettings: async (...args) =>
      plainSettings(await updateSettings(...args)),
    getSource: first("getSource", "pluginId"),
    token: first("token", "pluginId"),
    install: same("install"),
    startInstall: same("startInstall"),
    installJobs: {
      list: jobs.same("list"),
      get: jobs.first("get", "jobId"),
      cancel: jobs.first("cancel", "jobId"),
    },
    checkUpdates: same("checkUpdates"),
    listUpdateResults: same("listUpdateResults"),
    applyUpdate: first("applyUpdate", "pluginId"),
    startUpdate: first("experimental_startUpdate", "pluginId"),
    updateJobs: {
      list: updates.same("list"),
      get: updates.first("get", "jobId"),
    },
    catalog: {
      search: async (query, options) =>
        api().catalog.search({ ...options, query }),
      status: catalog.same("status"),
      installPlan: catalog.first("installPlan", "entryId"),
      install: catalog.first("install", "entryId"),
      startInstall: catalog.first("startInstall", "entryId"),
    },
    marketplaces: {
      list: markets.same("list"),
      add: markets.same("add"),
      refresh: markets.same("refresh"),
      remove: markets.first("remove", "name"),
      setEnabled: markets.first("setEnabled", "name"),
    },
    listServices: same("listServices"),
    chooseService: first("chooseService", "service"),
    callService: same("callService"),
    discoverRpc: same("experimental_discoverRpc"),
    callRpc: async (pluginId, options) =>
      api().callRpc({ ...options, pluginId: resourceId(pluginId) }),
    getSafeMode: same("experimental_getSafeMode"),
    setSafeMode: same("experimental_setSafeMode"),
    pruneCache: same("experimental_pruneCache"),
  };
}

export function skillCalls(resolve: ResolveSdk): Skills {
  const api = () => resolve().skills;
  const { same, first } = callsOf(api);
  const registry = callsOf(() => api().registry);
  return {
    list: same("list"),
    listFiles: first("listFiles", "skillId"),
    getContent: first("getContent", "skillId"),
    update: first("update", "skillId"),
    remove: first("remove", "skillId"),
    registry: {
      search: registry.same("search"),
      get: registry.first("get", "registrySkillId"),
      entries: async (registrySkillIds, options) =>
        api().registry.entries({ ...options, registrySkillIds }),
      detail: registry.first("detail", "skillId"),
      repositoryStars: registry.first("repositoryStars", "source"),
      install: registry.first("install", "registrySkillId"),
    },
  };
}

export function themeCalls(resolve: ResolveSdk): Theme {
  const { same, first } = callsOf(() => resolve().theme);
  return {
    get: same("get"),
    catalog: same("catalog"),
    resolve: first("resolve", "themeId"),
    set: same("set"),
  };
}

export function threadSectionCalls(resolve: ResolveSdk): ThreadSections {
  const { same, first } = callsOf(() => resolve().threadSections);
  return {
    list: same("list"),
    create: same("create"),
    update: first("update", "id"),
    delete: first("delete", "id"),
  };
}

export function accessCalls(resolve: ResolveSdk): Access {
  const { same, first } = callsOf(() => resolve().experimental_access);
  return {
    session: same("session"),
    createPairing: same("createPairing"),
    redeemPairing: same("redeemPairing"),
    pairDevice: same("pairDevice"),
    listCredentials: same("listCredentials"),
    revokeCredential: first("revokeCredential", "id"),
    signOut: same("signOut"),
    setRequireSignIn: same("setRequireSignIn"),
  };
}
