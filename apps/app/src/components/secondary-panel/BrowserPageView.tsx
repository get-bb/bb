import { createContext, useContext, type ReactNode } from "react";
import { PluginBrowserToolbarActions } from "@/components/plugin/PluginBrowserToolbarActions";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";

interface BrowserTabView {
  tabId: string;
  threadId: string;
  url: string;
  controllerLabel: string | null;
  onStopControl: () => void;
  onTakeOver: () => void;
  isPageDrawn: boolean;
  snapshotUrl: string | null;
  setPageElement: (element: HTMLDivElement | null) => void;
}

const BrowserTabViewContext = createContext<BrowserTabView | null>(null);
export const BrowserTabViewProvider = BrowserTabViewContext.Provider;

export function BrowserToolbarActions() {
  const view = useContext(BrowserTabViewContext);
  const isCompactViewport = useIsCompactViewport();
  if (view === null) return null;
  return (
    <PluginBrowserToolbarActions
      threadId={view.threadId}
      tabId={view.tabId}
      url={view.url}
      isCompactViewport={isCompactViewport}
    />
  );
}

export function BrowserPageView({ children }: { children?: ReactNode }) {
  const view = useContext(BrowserTabViewContext);
  if (view === null) return null;
  const {
    controllerLabel,
    isPageDrawn,
    onStopControl,
    onTakeOver,
    setPageElement,
    snapshotUrl,
  } = view;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {controllerLabel !== null ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-3 border-b border-border bg-surface-recessed px-3 py-2 text-xs"
        >
          <span className="min-w-0 flex-1 truncate">
            {controllerLabel} is controlling this tab
          </span>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-state-hover"
            onClick={onStopControl}
          >
            Stop
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-state-hover"
            onClick={onTakeOver}
          >
            Take over
          </button>
        </div>
      ) : null}
      <div ref={setPageElement} className="relative min-h-0 flex-1">
        {isPageDrawn ? null : children}
        {snapshotUrl !== null ? (
          <img
            src={snapshotUrl}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full"
          />
        ) : null}
      </div>
    </div>
  );
}
