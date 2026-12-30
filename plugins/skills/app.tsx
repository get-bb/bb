import {
  Device,
  Ui,
  Composer,
  Hosts,
  Navigate,
  Providers,
  Shell,
  System,
  Skills,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { Button } from "@bb/shared-ui/button";
import { PROJECT_LIST_ACTION_BUTTON_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { cn } from "@bb/shared-ui/lib/utils";
import { lazy, type NavPanelProps } from "@get-bb/plugin/ui";
import { SkillsScreen, SkillsView } from "./contract";
import { MY_SKILLS, PANEL_PATH } from "./routes";
import { useSkillFile } from "./skill-file";
import { useSkillsPage } from "./use-skills-page";
import { useSkillsPageTitle } from "./page-title";

const SkillsPanel = lazy(() => import("./panel"));
const DetailView = lazy(async () => ({
  default: (await import("./SkillDetailView")).SkillDetailView,
}));
const CreateButton = lazy(async () => ({
  default: (await import("./create-skill")).CreateSkillButton,
}));

function SkillsSidebar({ subPath }: NavPanelProps) {
  const {
    page: { kind },
    marketplace,
  } = useSkillsPage(subPath);
  const pages = [
    ...(marketplace
      ? [
          {
            label: "Browse skills",
            subPath: "",
            active: kind === "browse" || kind === "registry",
          },
        ]
      : []),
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
          <Ui.UrlLink
            href={`/plugins/bb--skills/${PANEL_PATH}${page.subPath}`}
            aria-current={page.active ? "page" : undefined}
          >
            <span className="min-w-0 flex-1 truncate text-left">
              {page.label}
            </span>
          </Ui.UrlLink>
        </Button>
      ))}
    </div>
  );
}

export default definePlugin({
  inject: [
    Device,
    Ui,
    System,
    Hosts,
    Providers,
    Shell,
    Composer,
    Navigate,
    Skills,
    SkillsScreen,
  ],
  provides: [SkillsView],
  apply(ctx) {
    const open = (subPath: string) =>
      ctx.navigate.toPluginPanel(PANEL_PATH, { subPath });
    ctx.provide(SkillsView, {
      openRegistrySkill: (id) => open("registry/" + id),
      openSkill: (id) => open("skill/" + id),
      CreateButton,
      DetailView,
      useSkillFile,
    });
    ctx.shell.navPanel.add({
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
