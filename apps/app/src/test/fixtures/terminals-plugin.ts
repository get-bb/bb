import { resolve } from "node:path";
import { isPluginAppDefinition } from "@/lib/plugin-app-definition";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import {
  removePluginSlotRegistrations,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { collectFixturePlugin } from "./plugin-context";
import { makePluginRegistrationSet } from "./plugins";

const TERMINALS_APP_MODULE = resolve(
  __dirname,
  "../../../../../plugins/terminals/app.tsx",
);

const TERMINALS_PLUGIN_ID = "bb--terminals";

type TerminalUnderTest = "bb's own terminal" | "the Terminals plugin";

export const TERMINALS_UNDER_TEST: readonly TerminalUnderTest[] = [
  "bb's own terminal",
  "the Terminals plugin",
];

type TerminalRegistrations = Pick<
  ReturnType<typeof collectFixturePlugin>,
  "appContext" | "terminalRenderers"
>;

let registrations: Promise<TerminalRegistrations> | null = null;

function loadTerminalRegistrations(): Promise<TerminalRegistrations> {
  registrations ??= (async () => {
    installPluginRuntime();
    const module: { default?: unknown } = await import(
      /* @vite-ignore */ TERMINALS_APP_MODULE
    );
    if (!isPluginAppDefinition(module.default)) {
      throw new Error("terminals' app.tsx exports no plugin app definition");
    }
    const { appContext, terminalRenderers } = collectFixturePlugin(
      TERMINALS_PLUGIN_ID,
      module.default,
    );
    return { appContext, terminalRenderers };
  })();
  return registrations;
}

export async function drawTerminalsWith(
  terminal: TerminalUnderTest,
): Promise<void> {
  if (terminal === "bb's own terminal") {
    removePluginSlotRegistrations(TERMINALS_PLUGIN_ID);
    return;
  }
  setBuiltinPluginIds([TERMINALS_PLUGIN_ID]);
  setPluginSlotRegistrations(
    TERMINALS_PLUGIN_ID,
    makePluginRegistrationSet(await loadTerminalRegistrations()),
  );
}

export function isDrawnByPlugin(container: HTMLElement): boolean {
  return (
    container.querySelector(`[data-bb-plugin="${TERMINALS_PLUGIN_ID}"]`) !==
    null
  );
}
