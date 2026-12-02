import { isDoCodeSettingsPath } from "../components/docode/settingsNav";
import { Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { RotateCcwIcon } from "~/lib/icons";
import { Button } from "@astryxdesign/core/Button";
import { useSettingsRestore } from "../components/settings/SettingsPanels";

import { SettingsBreadcrumb } from "../components/settings/SettingsBreadcrumb";
import { ShellMain } from "../components/shell/ShellMain";
import { useNavigateToMainApp } from "../components/sidebar/mainAppLocation";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useEscapeToGoBack } from "../hooks/useNavigateBack";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { SettingsScopeNotice } from "../components/settings/SettingsScopeNotice";
import { getSettingsSearchTargetScope } from "../components/settings/settingsSearch";

function RestoreDeviceDefaultsButton({ onRestored }: { onRestored: () => void }) {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(onRestored);
  return (
    <Button
      label="Restore device defaults"
      size="sm"
      variant="ghost"
      // A rare action: in the header's quiet tone, not the weight of a title.
      className="font-normal text-muted-foreground"
      icon={<RotateCcwIcon className="size-3.5" />}
      isDisabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    />
  );
}

function SettingsScopeBoundary(props: { pathname: string; children: ReactNode }) {
  // do-code: Do Code's own pages apply to a person or a workspace, which they choose
  // themselves; the project and environment scope below does not gate them.
  if (isDoCodeSettingsPath(props.pathname)) return props.children;
  return <EnvironmentSettingsScopeBoundary {...props} />;
}

function EnvironmentSettingsScopeBoundary({ children }: { pathname: string; children: ReactNode }) {
  const hash = useLocation({ select: (location) => location.hash });
  const searchTarget = getSettingsSearchTargetScope(hash);
  if (searchTarget?.requiresThreadAutoSettlement) {
    return (
      <SettingsScopeNotice>
        {`${searchTarget.title} requires a supporting environment. Connect or update an environment to continue.`}
      </SettingsScopeNotice>
    );
  }
  return children;
}

function SettingsContentLayout() {
  const location = useLocation();
  const navigateToMainApp = useNavigateToMainApp();
  useEscapeToGoBack(navigateToMainApp);
  const [restoreSignal, setRestoreSignal] = useState(0);

  return (
    <ShellMain className="isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkspacePageHeader electron={false}>
          <div className="flex w-full items-center gap-3">
            <SettingsBreadcrumb pathname={location.pathname} />
            {location.pathname === "/settings/general" ? (
              <div className="ms-auto flex shrink-0 items-center">
                <RestoreDeviceDefaultsButton
                  onRestored={() => setRestoreSignal((value) => value + 1)}
                />
              </div>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <div key={restoreSignal} className="min-h-0 flex flex-1 flex-col">
          <SettingsScopeBoundary pathname={location.pathname}>
            <Outlet />
          </SettingsScopeBoundary>
        </div>
      </div>
    </ShellMain>
  );
}

function SettingsRouteLayout() {
  return (
    <SettingsScopeProvider>
      <SettingsContentLayout />
    </SettingsScopeProvider>
  );
}

export const Route = createFileRoute("/settings")({
  beforeLoad: async ({ context, location }) => {
    if (context.authGateState.status !== "authenticated") {
      throw redirect({ to: "/login", replace: true });
    }

    if (location.pathname === "/settings") {
      throw redirect({ to: "/settings/general", replace: true });
    }
  },
  component: SettingsRouteLayout,
});
