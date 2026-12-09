import {
  Component,
  Suspense,
  useLayoutEffect,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { Pill } from "@bb/shared-ui/pill";
import { useRouteAnchorDelegate } from "@/components/ui/app-route-anchor";
import { usePluginCss } from "@/lib/plugin-css";
import { pluginRootProps } from "@/lib/portal-scope";
import {
  PluginContext,
  PluginSlotOwnershipContext,
  PluginSlotRevealingContext,
  type PluginSlotOwnershipRegistry,
} from "./plugin-context";

const crashedSlotInstances = new Map<string, string | undefined>();

function isSlotInstanceCrashed(
  instanceKey: string,
  resetKey: string | undefined,
): boolean {
  return (
    crashedSlotInstances.has(instanceKey) &&
    crashedSlotInstances.get(instanceKey) === resetKey
  );
}
const ownedStateReleasesBySlotInstance = new Map<
  string,
  Map<symbol, () => void>
>();

function registerSlotOwnedState(
  instanceKey: string,
  owner: symbol,
  release: () => void,
): void {
  let releases = ownedStateReleasesBySlotInstance.get(instanceKey);
  if (!releases) {
    releases = new Map();
    ownedStateReleasesBySlotInstance.set(instanceKey, releases);
  }
  releases.set(owner, release);
}

function unregisterSlotOwnedState(instanceKey: string, owner: symbol): void {
  const releases = ownedStateReleasesBySlotInstance.get(instanceKey);
  releases?.delete(owner);
  if (releases?.size === 0) {
    ownedStateReleasesBySlotInstance.delete(instanceKey);
  }
}

function releaseSlotInstanceOwnedState(instanceKey: string): void {
  const releases = [
    ...(ownedStateReleasesBySlotInstance.get(instanceKey)?.values() ?? []),
  ];
  ownedStateReleasesBySlotInstance.delete(instanceKey);
  for (const release of releases) release();
}

function pluginSlotInstanceKey(
  pluginId: string,
  slotKind: string,
  slotId: string,
  instanceId?: string,
): string {
  const base = `${pluginId}/${slotKind}/${slotId}`;
  return instanceId === undefined ? base : `${base}/${instanceId}`;
}

export function isPluginSlotCrashed(
  pluginId: string,
  slotKind: string,
  slotId: string,
  resetKey?: string,
): boolean {
  return isSlotInstanceCrashed(
    pluginSlotInstanceKey(pluginId, slotKind, slotId),
    resetKey,
  );
}

export function markPluginSlotCrashed(
  pluginId: string,
  slotKind: string,
  slotId: string,
  resetKey: string | undefined,
  error: Error,
): void {
  const instanceKey = pluginSlotInstanceKey(pluginId, slotKind, slotId);
  crashedSlotInstances.set(instanceKey, resetKey);
  console.warn(
    resetKey === undefined
      ? `[plugin:${pluginId}] slot "${instanceKey}" crashed and is disabled for this session: ${error.message}`
      : `[plugin:${pluginId}] slot "${instanceKey}" crashed and is disabled until its input changes: ${error.message}`,
  );
}

export function resetCrashedPluginSlots(pluginId: string): void {
  const prefix = `${pluginId}/`;
  for (const key of [...crashedSlotInstances.keys()]) {
    if (key.startsWith(prefix)) crashedSlotInstances.delete(key);
  }
}

export function resetAllCrashedPluginSlotsForTest(): void {
  crashedSlotInstances.clear();
}

function CrashedPluginChip({ pluginId }: { pluginId: string }) {
  return (
    <Pill variant="outline" className="text-muted-foreground">
      plugin {pluginId} crashed
    </Pill>
  );
}

function MarkSlotRevealed({ onReveal }: { onReveal: () => void }) {
  useLayoutEffect(onReveal, [onReveal]);
  return null;
}

interface PluginSlotBoundaryProps {
  pluginId: string;
  instanceKey: string;
  children: ReactNode;
  fallback?: ReactNode;
  resetKey?: string;
  onCrash?: (pluginId: string) => void;
}

interface PluginSlotBoundaryState {
  crashed: boolean;
  resetKey: string | undefined;
}

class PluginSlotBoundary extends Component<
  PluginSlotBoundaryProps,
  PluginSlotBoundaryState
> {
  private readonly ownedStateReleases = new Map<symbol, () => void>();

  private revealed = false;

  private readonly isRevealing = () => !this.revealed;

  private readonly markRevealed = () => {
    this.revealed = true;
  };

  private readonly ownershipRegistry: PluginSlotOwnershipRegistry = {
    register: (owner, release) => {
      this.ownedStateReleases.set(owner, release);
      registerSlotOwnedState(this.props.instanceKey, owner, release);
    },
    unregister: (owner) => {
      this.ownedStateReleases.delete(owner);
      unregisterSlotOwnedState(this.props.instanceKey, owner);
    },
  };

  constructor(props: PluginSlotBoundaryProps) {
    super(props);
    this.state = {
      crashed: isSlotInstanceCrashed(props.instanceKey, props.resetKey),
      resetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError(): Pick<PluginSlotBoundaryState, "crashed"> {
    return { crashed: true };
  }

  static getDerivedStateFromProps(
    props: PluginSlotBoundaryProps,
    state: PluginSlotBoundaryState,
  ): PluginSlotBoundaryState | null {
    if (props.resetKey === state.resetKey) {
      return null;
    }
    return {
      crashed: isSlotInstanceCrashed(props.instanceKey, props.resetKey),
      resetKey: props.resetKey,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    releaseSlotInstanceOwnedState(this.props.instanceKey);
    this.ownedStateReleases.clear();
    crashedSlotInstances.set(this.props.instanceKey, this.props.resetKey);
    console.warn(
      this.props.resetKey === undefined
        ? `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled for this session: ${error.message}`
        : `[plugin:${this.props.pluginId}] slot "${this.props.instanceKey}" crashed and is disabled until its input changes: ${error.message}`,
      info.componentStack,
    );
    try {
      this.props.onCrash?.(this.props.pluginId);
    } catch (notifyError) {
      console.warn(
        `[plugin:${this.props.pluginId}] slot crash notifier failed`,
        notifyError,
      );
    }
  }

  override componentWillUnmount(): void {
    this.releaseOwnedState();
  }

  private releaseOwnedState(): void {
    const entries = [...this.ownedStateReleases.entries()];
    this.ownedStateReleases.clear();
    for (const [owner, release] of entries) {
      unregisterSlotOwnedState(this.props.instanceKey, owner);
      release();
    }
  }

  override render(): ReactNode {
    if (
      this.state.crashed ||
      isSlotInstanceCrashed(this.props.instanceKey, this.props.resetKey)
    ) {
      return this.props.fallback === undefined ? (
        <CrashedPluginChip pluginId={this.props.pluginId} />
      ) : (
        this.props.fallback
      );
    }
    return (
      <PluginSlotOwnershipContext.Provider value={this.ownershipRegistry}>
        <PluginSlotRevealingContext.Provider value={this.isRevealing}>
          <Suspense fallback={null}>
            <MarkSlotRevealed onReveal={this.markRevealed} />
            {this.props.children}
          </Suspense>
        </PluginSlotRevealingContext.Provider>
      </PluginSlotOwnershipContext.Provider>
    );
  }
}

interface PluginSlotMountProps {
  pluginId: string;
  slotKind: string;
  slotId: string;
  children: ReactNode;
  crashFallback?: ReactNode;
  crashResetKey?: string;
  instanceId?: string;
  wrapRoot?: boolean;
  onCrash?: (pluginId: string) => void;
}

export function PluginSlotMount({
  pluginId,
  slotKind,
  slotId,
  children,
  crashFallback,
  crashResetKey,
  instanceId,
  wrapRoot = true,
  onCrash,
}: PluginSlotMountProps) {
  const onRouteAnchorClick = useRouteAnchorDelegate();
  usePluginCss(pluginId);
  return (
    <PluginContext.Provider value={pluginId}>
      <PluginSlotBoundary
        pluginId={pluginId}
        instanceKey={pluginSlotInstanceKey(
          pluginId,
          slotKind,
          slotId,
          instanceId,
        )}
        fallback={crashFallback}
        {...(crashResetKey === undefined ? {} : { resetKey: crashResetKey })}
        {...(onCrash ? { onCrash } : {})}
      >
        {wrapRoot ? (
          <div
            {...pluginRootProps(pluginId)}
            className="contents"
            onClick={onRouteAnchorClick}
          >
            {children}
          </div>
        ) : (
          children
        )}
      </PluginSlotBoundary>
    </PluginContext.Provider>
  );
}
