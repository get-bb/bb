import { useMemo } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { PageHeaderActions } from "@/components/layout/page-header-actions";
import { SettingsSlotEntryMount } from "@/components/settings/SettingsSlotEntryMount";
import { PageShell } from "@/components/ui/page-shell.js";
import {
  usePluginFrontendSettled,
  usePluginSlotKind,
} from "@/lib/plugin-slots";
import {
  getSettingsSectionPath,
  readSettingsSlot,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  SETTINGS_PLUGIN_ID,
  SETTINGS_SLOTS,
  type SettingsDetailProps,
} from "@/lib/settings-slots";

export function SettingsDetailView({
  section,
  param,
}: {
  section: SettingsSectionId;
  param: string;
}) {
  const id = useParams()[param] ?? "";
  const navigate = useNavigate();
  const slots = usePluginSlotKind("appSlots");
  const entry = useMemo(
    () =>
      readSettingsSlot<SettingsDetailProps>(slots, "detail").find(
        (candidate) => candidate.id === section,
      ),
    [section, slots],
  );
  const settled = usePluginFrontendSettled(SETTINGS_PLUGIN_ID);
  const listPath = getSettingsSectionPath(section);
  if (entry === undefined && settled) return <Navigate to={listPath} replace />;
  return (
    <PageShell contentClassName="pt-4 md:pt-5">
      {entry === undefined ? null : (
        <div className="mx-auto w-full max-w-3xl">
          <SettingsSlotEntryMount
            entry={entry}
            slot={SETTINGS_SLOTS.detail}
            input={{
              Actions: PageHeaderActions,
              id,
              onRemoved: () => void navigate(listPath, { replace: true }),
            }}
          />
        </div>
      )}
    </PageShell>
  );
}
