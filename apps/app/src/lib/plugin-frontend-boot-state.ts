import { useSyncExternalStore } from "react";

type PluginFrontendBootPhase = "idle" | "booting" | "complete";

let phase: PluginFrontendBootPhase = "idle";
let settleFloorReached = false;
let serverPluginsStarting = false;
let reconcilePending = false;
let loadFailed = false;
let settledOnce = false;
let loadingDeadlineReached = false;
const listeners = new Set<() => void>();

function notify(): void {
  if (!settledOnce && getSettledSnapshot()) settledOnce = true;
  for (const listener of listeners) listener();
}

export function markPluginFrontendBootStarted(): void {
  if (phase !== "idle") return;
  phase = "booting";
  notify();
}

export function markPluginFrontendsSettled(): void {
  if (phase === "complete") return;
  phase = "complete";
  notify();
}

export function markPluginFrontendSettleFloorReached(): void {
  if (settleFloorReached) return;
  settleFloorReached = true;
  notify();
}

export function markPluginFrontendLoadingDeadlineReached(): void {
  if (loadingDeadlineReached) return;
  loadingDeadlineReached = true;
  notify();
}

export function setServerPluginsStarting(starting: boolean): void {
  if (serverPluginsStarting === starting) return;
  serverPluginsStarting = starting;
  notify();
}

export function setPluginFrontendReconcilePending(pending: boolean): void {
  if (reconcilePending === pending) return;
  reconcilePending = pending;
  notify();
}

export function setPluginFrontendLoadFailed(failed: boolean): void {
  if (loadFailed === failed) return;
  loadFailed = failed;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSettledSnapshot(): boolean {
  return (
    !serverPluginsStarting &&
    !reconcilePending &&
    (phase === "complete" || (phase === "idle" && settleFloorReached))
  );
}

function getBootCompleteSnapshot(): boolean {
  return phase === "complete" && !serverPluginsStarting && !reconcilePending;
}

export const pluginFrontendSettledStore = {
  getSnapshot: getSettledSnapshot,
  subscribe,
};
export const pluginFrontendSettledOnceStore = {
  getSnapshot: () => settledOnce,
  subscribe,
};
export const pluginFrontendLoadFailedStore = {
  getSnapshot: () => loadFailed,
  subscribe,
};

export function usePluginFrontendsSettled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSettledSnapshot,
    getSettledSnapshot,
  );
}

function getSettledOnceSnapshot(): boolean {
  return settledOnce;
}

export function usePluginFrontendsSettledOnce(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSettledOnceSnapshot,
    getSettledOnceSnapshot,
  );
}

function getLoadingDeadlineReachedSnapshot(): boolean {
  return loadingDeadlineReached;
}

export function usePluginFrontendLoadingDeadlineReached(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLoadingDeadlineReachedSnapshot,
    getLoadingDeadlineReachedSnapshot,
  );
}

function getLoadFailedSnapshot(): boolean {
  return loadFailed;
}

export function usePluginFrontendLoadFailed(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLoadFailedSnapshot,
    getLoadFailedSnapshot,
  );
}

export function usePluginFrontendBootComplete(): boolean {
  return useSyncExternalStore(
    subscribe,
    getBootCompleteSnapshot,
    getBootCompleteSnapshot,
  );
}

export function resetPluginFrontendBootStateForTest(): void {
  phase = "idle";
  settleFloorReached = false;
  serverPluginsStarting = false;
  reconcilePending = false;
  loadFailed = false;
  settledOnce = false;
  loadingDeadlineReached = false;
}
