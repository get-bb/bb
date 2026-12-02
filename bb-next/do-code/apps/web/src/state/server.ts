import { withoutDoCodeHiddenCommands } from "../doCode";
import type { ResolvedKeybindingsConfig } from "@do-code/shared/types";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@do-code/shared/keybindings";
import { Atom } from "effect/reactivity";

/**
 * The app's shortcuts: its defaults, less those for what Do Code switched off (doCode.ts).
 * Do Code has no keybindings file, so nobody's are their own.
 */
const KEYBINDINGS: ResolvedKeybindingsConfig = withoutDoCodeHiddenCommands(
  DEFAULT_RESOLVED_KEYBINDINGS,
) as ResolvedKeybindingsConfig;

export const keybindingsAtom = Atom.make((): ResolvedKeybindingsConfig => KEYBINDINGS).pipe(
  Atom.withLabel("web-keybindings"),
);
