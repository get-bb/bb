import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface PageHeaderActionsHost {
  target: HTMLElement | null;
  setTarget: (target: HTMLElement | null) => void;
}

const PageHeaderActionsContext = createContext<PageHeaderActionsHost | null>(
  null,
);

export function PageHeaderActionsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  return (
    <PageHeaderActionsContext.Provider value={{ target, setTarget }}>
      {children}
    </PageHeaderActionsContext.Provider>
  );
}

export function PageHeaderActionsTarget() {
  const host = useContext(PageHeaderActionsContext);
  return (
    <div
      ref={host?.setTarget}
      data-testid="page-header-actions"
      className="flex items-center gap-2 empty:hidden"
    />
  );
}

export function PageHeaderActions({ children }: { children: ReactNode }) {
  const host = useContext(PageHeaderActionsContext);
  if (host === null) return <>{children}</>;
  if (host.target === null) return null;
  return createPortal(children, host.target);
}
