/**
 * Do Code's own: a workspace's skills and its connectors, each a built-in feature with a section
 * of its own (PluginsSkills, PluginsConnectors).
 */
import { DoCodeSettingsPage } from "./DoCodeSettingsPage";
import { PluginsConnectors } from "./PluginsConnectors";
import { PluginsSkills } from "./PluginsSkills";

export function SkillsSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) =>
        state.workspace === null ? null : (
          <>
            <PluginsSkills key={`s:${state.workspace.id}`} workspace={state.workspace} />
            <PluginsConnectors key={`c:${state.workspace.id}`} workspace={state.workspace} />
          </>
        )
      }
    </DoCodeSettingsPage>
  );
}
