import {
  defineAppPlugin,
  system,
  hosts,
  providers,
  slots,
} from "@get-bb/plugin-sdk/next";
import { composer, navigate, navigation } from "@get-bb/plugin-sdk/next/app";
import { Button } from "@bb/shared-ui/button";
import { PROJECT_LIST_ACTION_BUTTON_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  experimental_lazy,
  UrlLink,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { MY_SKILLS, PANEL_PATH, parseSkillsPage } from "./routes";
import { useSkillsPageTitle } from "./page-title";

const SkillsPanel = experimental_lazy(() => import("./panel"));

function SkillsSidebar({ subPath }: PluginNavPanelProps) {
  const { kind } = parseSkillsPage(subPath);
  const pages = [
    {
      label: "Browse skills",
      subPath: "",
      active: kind === "browse" || kind === "registry",
    },
    {
      label: "My skills",
      subPath: "/" + MY_SKILLS,
      active: kind === "library" || kind === "skill",
    },
  ];
  return (
    <div className="mt-1 space-y-0.5">
      {pages.map((page) => (
        <Button
          asChild
          key={page.label}
          variant="ghost"
          size="sm"
          className={cn(
            PROJECT_LIST_ACTION_BUTTON_CLASS,
            "w-full",
            page.active && "bg-sidebar-accent text-sidebar-foreground",
          )}
        >
          <UrlLink
            href={`/plugins/bb--skills/${PANEL_PATH}${page.subPath}`}
            aria-current={page.active ? "page" : undefined}
          >
            <span className="min-w-0 flex-1 truncate text-left">
              {page.label}
            </span>
          </UrlLink>
        </Button>
      ))}
    </div>
  );
}

export default defineAppPlugin({
  inject: { system, hosts, providers, slots, composer, navigation: navigate },
  apply(ctx) {
    ctx.slots.register(navigation, {
      id: "library",
      path: PANEL_PATH,
      title: "Skills",
      icon: "Zap",
      component: SkillsPanel,
      usePageTitle: useSkillsPageTitle,
      sidebar: SkillsSidebar,
    });
  },
});
