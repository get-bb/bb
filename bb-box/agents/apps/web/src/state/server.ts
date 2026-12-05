import { withoutAgentsHiddenCommands } from "../agents";
import { serves } from "../served";
import type { ResolvedKeybindingsConfig } from "@bb-box/agents-shared/types";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@bb-box/agents-shared/keybindings";
import { Atom } from "effect/reactivity";

/**
 * The app's shortcuts: its defaults, less those for what Agents switched off or its backend
 * does not serve here (agents.ts). Agents has no keybindings file, so nobody's are their own.
 * Made when first read, once the frame has said what is served.
 */
export const keybindingsAtom = Atom.make(
  (): ResolvedKeybindingsConfig =>
    withoutAgentsHiddenCommands(
      DEFAULT_RESOLVED_KEYBINDINGS,
      serves,
    ) as ResolvedKeybindingsConfig,
).pipe(Atom.withLabel("web-keybindings"));
