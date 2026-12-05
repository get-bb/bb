import { createContext, useContext, useMemo } from "react";
import { getMarketplaceRoutePath } from "@bb/client-core";
import {
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";

export const PanelLocation = createContext<PluginNavPanelProps>({
  subPath: "",
});
export function parseMarketplaceRoute(path: string) {
  if (!path) return { kind: "browse" } as const;
  const [kind, ...rest] = path.split("/");
  if ((kind === "entry" || kind === "author") && rest.length && rest[0]) {
    try {
      return {
        kind,
        id: rest.map((s) => decodeURIComponent(s)).join("/"),
      } as const;
    } catch {
      return { kind: "missing" } as const;
    }
  }
  return { kind: "missing" } as const;
}
export function marketplaceHref(subPath = "", search = "") {
  const root = getMarketplaceRoutePath();
  return (
    root +
    (subPath ? "/" + subPath : "") +
    (search ? "?" + search.replace(/^\?/u, "") : "")
  );
}
export function usePanelParams() {
  const { subPath, experimental_search = "" } = useContext(PanelLocation);
  const params = useMemo(
    () => new URLSearchParams(experimental_search),
    [experimental_search],
  );
  const navigate = useBbNavigate();
  return {
    params,
    change(change: (next: URLSearchParams) => void, replace = true) {
      const next = new URLSearchParams(params);
      change(next);
      const route = parseMarketplaceRoute(subPath);
      navigate.toPluginPanel("browse", {
        subPath:
          route.kind === "author" || route.kind === "entry"
            ? route.kind + "/" + route.id
            : "",
        experimental_search: next.toString(),
        replace,
      });
    },
  };
}
