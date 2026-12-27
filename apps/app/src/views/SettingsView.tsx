import "@bb/shared-ui/icon-extended";
import { Navigate, useLocation } from "react-router-dom";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import {
  SETTINGS_SECTION_VIEWS,
  type SettingsSectionView,
} from "@/components/settings/settings-section-views";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { PageShell } from "@/components/ui/page-shell.js";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";

const KEEP_LOADED = Object.entries(SETTINGS_SECTION_VIEWS).flatMap(
  ([id, { keepLoaded }]) =>
    keepLoaded === undefined ? [] : [{ id, component: keepLoaded }],
);

function SettingsSectionContent({ view }: { view: SettingsSectionView }) {
  const { component: Section, description, layout = "page" } = view;
  if (layout === "own-header") return <Section />;
  return (
    <SettingsPage description={description}>
      <Section />
    </SettingsPage>
  );
}

function SettingsContent() {
  const { pathname } = useLocation();
  const experiments = useSystemConfig().data?.experiments;
  const { activePluginId, activeSection, hasUnknownSection } =
    useSettingsNavState();
  const view =
    activeSection === null ? null : SETTINGS_SECTION_VIEWS[activeSection];
  const switchedOff =
    view?.experiment !== undefined && experiments?.[view.experiment] === false;
  if (hasUnknownSection || switchedOff) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }
  if (view?.layout === "full-width") {
    const Section = view.component;
    return <Section />;
  }
  return (
    <PageShell key={pathname} contentClassName="pt-4 md:pt-5">
      <div className="mx-auto w-full max-w-3xl pb-10">
        {activePluginId !== null ? (
          <PluginSettingsPage pluginId={activePluginId} />
        ) : view !== null ? (
          <SettingsSectionContent view={view} />
        ) : null}
      </div>
    </PageShell>
  );
}

export function SettingsView() {
  useRevealSettingsSearchTarget();
  return (
    <>
      {KEEP_LOADED.map(({ id, component: KeepLoaded }) => (
        <KeepLoaded key={id} />
      ))}
      <SettingsContent />
    </>
  );
}
