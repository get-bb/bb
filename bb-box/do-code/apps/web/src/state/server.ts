import { withoutDoCodeHiddenCommands } from "../doCode";
import { serves } from "../served";
import type { ResolvedKeybindingsConfig } from "@do-code/shared/types";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@do-code/shared/keybindings";
import { Atom } from "effect/reactivity";

/**
 * The app's shortcuts: its defaults, less those for what Do Code switched off or its backend
 * does not serve here (doCode.ts). Do Code has no keybindings file, so nobody's are their own.
 * Made when first read, once the frame has said what is served.
 */
export const keybindingsAtom = Atom.make(
  (): ResolvedKeybindingsConfig =>
    withoutDoCodeHiddenCommands(
      DEFAULT_RESOLVED_KEYBINDINGS,
      serves,
    ) as ResolvedKeybindingsConfig,
).pipe(Atom.withLabel("web-keybindings"));
