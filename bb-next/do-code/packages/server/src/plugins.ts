import { doc, type InstalledPlugin, type PluginDefinition } from "@do-code/plugin"

/**
 * Which plugins are switched on or off, where someone has said. Kept for a workspace in its
 * actor, and for a person in the actor of their personal workspace. A plugin nobody has said
 * anything about follows its own default.
 */
export const EnabledDoc = doc<{ plugins: Record<string, boolean> }>("plugins.enabled", () => ({
  plugins: {},
}))

export type Choices = Readonly<Record<string, boolean>>

/**
 * The plugins that run, given what was chosen at each level, the narrower level last: the
 * workspace's choices, then those of the person who started a thread. A core plugin is always
 * on, and a plugin is off when one it requires is.
 */
export function selectPlugins(
  all: readonly PluginDefinition[],
  ...levels: readonly (Choices | undefined)[]
): PluginDefinition[] {
  const on = new Map<string, boolean>()
  for (const { manifest } of all) {
    let enabled = manifest.enabledByDefault ?? true
    for (const level of levels) {
      const chosen = level?.[manifest.id]
      if (chosen !== undefined) enabled = chosen
    }
    on.set(manifest.id, manifest.core === true || enabled)
  }
  // Switching a plugin off takes with it what cannot run without it, however deep.
  for (let changed = true; changed;) {
    changed = false
    for (const { manifest } of all) {
      if (on.get(manifest.id) !== true) continue
      if ((manifest.requires ?? []).some((id) => on.get(id) === false)) {
        on.set(manifest.id, false)
        changed = true
      }
    }
  }
  return all.filter(({ manifest }) => on.get(manifest.id) === true)
}

/** Every plugin of a deployment as a settings page lists it, for one level's choices. */
export function describePlugins(
  all: readonly PluginDefinition[],
  choices: Choices,
  inherited: readonly (Choices | undefined)[] = [],
): InstalledPlugin[] {
  const running = new Set(selectPlugins(all, ...inherited, choices).map((p) => p.manifest.id))
  return all.map(({ manifest }) => ({
    manifest,
    source: "builtin",
    enabled: running.has(manifest.id),
    core: manifest.core === true,
    default: manifest.enabledByDefault ?? true,
    setting: choices[manifest.id] ?? null,
  }))
}

/** The ids of a set of plugins, as one string to compare two sets by. */
export const signature = (plugins: readonly PluginDefinition[]): string =>
  plugins.map((plugin) => plugin.manifest.id).join(",")
