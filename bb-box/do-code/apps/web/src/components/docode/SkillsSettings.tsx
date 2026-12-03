/**
 * Do Code's own: the workspace's skills and its connectors, each a built-in feature with a section
 * of its own (PluginsSkills, PluginsConnectors).
 */
import { DoCodeSettingsPage } from "./DoCodeSettingsPage";
import { PluginsConnectors } from "./PluginsConnectors";
import { PluginsSkills } from "./PluginsSkills";

export function SkillsSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      <PluginsSkills />
      <PluginsConnectors />
    </DoCodeSettingsPage>
  );
}
