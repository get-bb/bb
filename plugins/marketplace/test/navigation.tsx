import type { ReactNode } from "react";
import {
  MemoryRouter as Router,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { getMarketplaceRoutePath } from "@bb/client-core";
import { PanelLocation } from "../navigation";

export function MemoryRouter({
  initialEntries = [getMarketplaceRoutePath()],
  children,
}: {
  initialEntries?: string[];
  children: ReactNode;
}) {
  return (
    <Router initialEntries={initialEntries}>
      <PanelTestHost>{children}</PanelTestHost>
    </Router>
  );
}

function PanelTestHost({ children }: { children: ReactNode }) {
  const location = useLocation(),
    navigate = useNavigate();
  return (
    <PanelLocation.Provider
      value={{
        subPath: location.pathname.slice(getMarketplaceRoutePath().length + 1),
        experimental_search: location.search,
      }}
    >
      <div
        onClick={(event) => {
          const anchor =
            event.target instanceof Element ? event.target.closest("a") : null;
          if (
            !anchor ||
            !anchor.getAttribute("href")?.startsWith("/") ||
            event.defaultPrevented
          )
            return;
          event.preventDefault();
          void navigate(anchor.getAttribute("href")!);
        }}
      >
        {children}
      </div>
    </PanelLocation.Provider>
  );
}
export function LocationProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}
