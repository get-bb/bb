import type { ReactNode } from "react";
import {
  planServices,
  serviceGroups,
  serviceIncompatibility,
  type ServiceSource,
  type Contribution,
} from "@bb/plugin-runtime";
import type { AppCatalog } from "@bb/domain/plugin-app-services";
import { ServiceApps, ServiceRoot } from "@/components/plugin/ServiceApps";
import { createAppOutlet } from "@/components/plugin/AppOutlet";
import {
  isPluginAppDefinition,
  collectPluginAppRegistrations,
} from "./plugin-app-definition";
import { appCoreNames, builtinViews } from "./builtin-views";
import { wsManager } from "./ws";
import { AppServiceClient } from "./app-service-client";
import { projectAppServices } from "./app-service-projections";
import type { PluginFrontendCandidate } from "./plugin-frontend";
import type { PluginRegistrationSet } from "./plugin-slots";

type Load = (
  candidate: PluginFrontendCandidate,
) => Promise<Record<string, unknown>>;
type Source = { source: ServiceSource; identity: string };
interface Published {
  candidate: PluginFrontendCandidate;
  module: Record<string, unknown>;
  registrations?: PluginRegistrationSet;
  contributions?: readonly Contribution[];
  signal: AbortSignal;
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class InstalledServiceApps {
  private readonly apps: ServiceApps;
  private readonly client: AppServiceClient;
  private enrolled = false;
  private readonly views: ReturnType<typeof builtinViews>;
  private updating = false;
  private initialized = false;
  private readonly disconnect: () => void;
  private readonly controller = new AbortController();
  private readonly sources = new Map<string, Source>();
  private readonly published = new Map<string, Published>();
  constructor(
    private readonly warn: (message: string) => void,
    retainCss: (pluginId: string) => () => void,
    reconcile: () => void,
  ) {
    this.views = builtinViews(() => {
      if (!this.updating && !this.controller.signal.aborted) reconcile();
    });
    this.apps = new ServiceApps(
      appCoreNames,
      (id, error) => warn("[plugin:" + id + "] " + errorMessage(error)),
      retainCss,
    );
    this.client = new AppServiceClient(reconcile);
    const resume = () => {
      if (!this.enrolled) return;
      this.reconnect();
      reconcile();
    };
    const unsubscribe = wsManager.onConnected(({ reconnected }) => {
      if (reconnected) resume();
    });
    window.addEventListener("online", resume);
    this.disconnect = () => {
      unsubscribe();
      window.removeEventListener("online", resume);
    };
  }
  reconnect() {
    this.client.reconnect();
    this.apps.reconnect();
  }
  stop() {
    this.disconnect();
    this.controller.abort();
    return this.apps.graph.stop();
  }
  private owner(pluginId: string, module: Record<string, unknown>) {
    const { v1App } = module;
    if (typeof v1App !== "function") throw Error("Expected a V1 app factory");
    const apps = this.apps;
    const definition: unknown = v1App(function Root({
      children,
    }: {
      children?: ReactNode;
    }) {
      return (
        <ServiceRoot apps={apps} pluginId={pluginId}>
          {children}
        </ServiceRoot>
      );
    });
    if (!isPluginAppDefinition(definition) || "apiVersion" in definition)
      throw Error("Expected a V1 page definition");
    const collected = collectPluginAppRegistrations(
      definition,
      this.warn,
      createAppOutlet,
    );
    if (collected.contentScripts.length)
      throw Error("A service page cannot register content scripts");
    return collected;
  }
  private entry(
    candidate: PluginFrontendCandidate,
    entry: AppCatalog[number],
    load: Load,
  ) {
    const { pluginId, bundle } = candidate;
    const { declaration, servers } = entry;
    if (bundle.hash !== entry.hash || !bundle.compatible)
      throw Error("Stale or incompatible service app bundle");
    const app = this.apps.source(
      pluginId,
      declaration.serviceManifest,
      async (scope) => {
        const module = await load(candidate);
        this.controller.signal.throwIfAborted();
        const registrations = declaration.v1Owner
          ? this.owner(pluginId, module)
          : undefined;
        const live: Published = {
          candidate,
          module,
          registrations,
          signal: scope.signal,
        };
        scope.effect(() => {
          this.published.set(pluginId, live);
          return () => {
            if (this.published.get(pluginId)?.signal === live.signal)
              this.published.delete(pluginId);
          };
        });
        return module.default;
      },
    );
    for (const request of app.manifest.inject) {
      const offered = this.views.source.manifest.provides.find(
        (item) => item.id === request.contract.id,
      );
      if (!offered) continue;
      const problem = serviceIncompatibility(request, offered);
      if (problem) throw Error(problem);
    }
    const { source, providers } = projectAppServices(this.client, app, servers);
    return [{ source, identity: bundle.hash }, ...providers];
  }
  async reconcile(candidates: PluginFrontendCandidate[], load: Load) {
    this.updating = true;
    try {
      return await this.update(candidates, load);
    } finally {
      this.updating = false;
    }
  }
  private async update(candidates: PluginFrontendCandidate[], load: Load) {
    this.enrolled = !!candidates.length;
    const { graph } = this.apps;
    const errors = new Map<string, string>();
    const desired = new Map<string, Source[]>();
    const keep = new Set<string>();
    const before = new Map(this.published);
    const { signal } = this.controller;
    let catalog: AppCatalog = [];
    if (candidates.length) {
      try {
        catalog = await this.client.describe(signal);
      } catch (error) {
        for (const { pluginId } of candidates)
          errors.set(pluginId, errorMessage(error));
      }
    }
    signal.throwIfAborted();
    for (const candidate of candidates) {
      const { pluginId } = candidate;
      if (errors.has(pluginId)) continue;
      try {
        const entry = catalog.find((app) => app.pluginId === pluginId);
        if (!entry) throw Error("Missing service app declaration");
        const items = this.entry(candidate, entry, load);
        desired.set(pluginId, items);
      } catch (error) {
        errors.set(pluginId, errorMessage(error));
      }
    }
    if (!this.initialized) {
      await graph.install(this.views.source);
      this.initialized = true;
    }
    const inputs = [
      this.views.source,
      ...[...desired.values()].flat().map((item) => item.source),
    ];
    const order = new Map<string, readonly string[]>();
    const choices = new Map<string, { selected: string }>();
    for (const [key, choice] of graph.plan.selections) {
      if (choice.status === "selected" && desired.has(choice.providerId))
        choices.set(key, { selected: choice.providerId });
    }
    for (const group of serviceGroups(inputs)) {
      try {
        const plan = planServices(group, choices);
        for (const [id, needs] of plan.active) {
          const entries = desired.get(id);
          if (!entries) continue;
          order.set(
            id,
            [...needs.values()].filter((owner) => desired.has(owner)),
          );
          for (const { source } of entries) keep.add(source.pluginId);
        }
        for (const [id, reason] of plan.waiting) errors.set(id, reason);
      } catch (error) {
        for (const { pluginId } of group)
          errors.set(pluginId, errorMessage(error));
      }
    }
    const removed = [...this.sources.keys()].filter((id) => !keep.has(id));
    if (removed.length) {
      await graph.remove(...removed);
      for (const id of removed) this.sources.delete(id);
    }
    for (const [id, needs] of order) {
      signal.throwIfAborted();
      if (needs.some((owner) => !this.published.has(owner))) continue;
      const changed = desired
        .get(id)!
        .filter(
          ({ source, identity }) =>
            this.sources.get(source.pluginId)?.identity !== identity,
        );
      if (!changed.length) continue;
      try {
        await graph.install(...changed.map((item) => item.source));
        for (const item of changed)
          this.sources.set(item.source.pluginId, item);
      } catch (error) {
        errors.set(id, errorMessage(error));
      }
    }
    for (const { pluginId } of candidates) {
      if (!errors.has(pluginId) && !this.published.has(pluginId))
        errors.set(
          pluginId,
          graph.pending(pluginId) ?? "Waiting for app dependencies",
        );
    }
    for (const [id, live] of this.published) {
      const update = this.views.collect(id, live.contributions);
      if (update) this.published.set(id, { ...live, ...update });
    }
    return { before, active: this.published, errors };
  }
}
