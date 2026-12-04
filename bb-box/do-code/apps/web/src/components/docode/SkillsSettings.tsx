/**
 * Do Code's own: the workspace's skills and its connectors, each a built-in feature with a section
 * of its own (PluginsSkills, PluginsConnectors), and the person's own skills, which are hers to
 * change whoever she is.
 */
import { DoCodeSettingsPage } from "./DoCodeSettingsPage";
import { PluginsConnectors } from "./PluginsConnectors";
import { PluginsSkills } from "./PluginsSkills";

export function SkillsSettings() {
  return (
    <DoCodeSettingsPage
      scope="workspace"
      yours="Your own skills are yours to change, below."
    >
      {(state) => (
        <>
          <PluginsSkills state={state} scope="workspace" />
          <PluginsSkills state={state} scope="person" />
          <PluginsConnectors state={state} />
        </>
      )}
    </DoCodeSettingsPage>
  );
}
