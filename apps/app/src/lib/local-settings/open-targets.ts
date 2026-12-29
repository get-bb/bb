import { atom } from "jotai";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import type {
  OpenTarget,
  OpenTargetChoice,
  OpenTargets,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { getWorkspaceOpenTargetFallbackLabel } from "@/components/workspace-open-target/workspace-open-target-display";
import { resolveWorkspaceOpenTargetIcon } from "@/components/workspace-open-target/workspace-open-target-icon-source";
import type { LocalHostDaemonAccessState } from "@/lib/local-host-daemon-access";
import {
  localHostDaemonAccessStateAtom,
  localHostDaemonReachableAtom,
  localWorkspaceOpenTargetsAtom,
  requestLocalHostDaemonAccessAtom,
} from "@/lib/system-config-atoms";
import { settledValueAtom } from "@/lib/use-async-atom-value";
import {
  fileOpenTargetPreferenceAtom,
  resolvePreferredWorkspaceOpenTarget,
  supportsWorkspaceOpenTargetCapability,
  workspaceOpenTargetPreferenceAtom,
  type StoredWorkspaceOpenTargetPreference,
  type WorkspaceOpenTargetCapability,
} from "@/lib/workspace-open-target-preference";
import { ofAtom, ready, type JotaiStore } from "./observables";

const NO_TARGETS: WorkspaceOpenTarget[] = [];
const accessAtom = settledValueAtom<LocalHostDaemonAccessState>(
  localHostDaemonAccessStateAtom,
  "unavailable",
);
const reachableAtom = settledValueAtom(localHostDaemonReachableAtom, false);
const targetsAtom = settledValueAtom(localWorkspaceOpenTargetsAtom, NO_TARGETS);

const present = (target: WorkspaceOpenTarget): OpenTarget => ({
  id: target.id,
  label: target.label,
  ...resolveWorkspaceOpenTargetIcon({ target }),
});

function presentChoice(
  targets: WorkspaceOpenTarget[],
  capability: WorkspaceOpenTargetCapability,
  preferredTargetId: StoredWorkspaceOpenTargetPreference,
): OpenTargetChoice {
  const resolved = resolvePreferredWorkspaceOpenTarget({
    capability,
    preferredTargetId,
    targets,
  });
  return {
    options: targets
      .filter((target) =>
        supportsWorkspaceOpenTargetCapability({ capability, target }),
      )
      .map(present),
    selected:
      resolved !== null
        ? present(resolved)
        : preferredTargetId === null
          ? null
          : {
              id: preferredTargetId,
              label: getWorkspaceOpenTargetFallbackLabel(preferredTargetId),
              ...resolveWorkspaceOpenTargetIcon({
                targetId: preferredTargetId,
              }),
            },
  };
}

const openTargetsAtom = atom((get): OpenTargets => {
  const targets = get(targetsAtom);
  return {
    access: get(accessAtom),
    connected: get(reachableAtom),
    directory: presentChoice(
      targets,
      "openDirectory",
      get(workspaceOpenTargetPreferenceAtom),
    ),
    file: presentChoice(targets, "openFile", get(fileOpenTargetPreferenceAtom)),
  };
});

export function createOpenTargets(store: JotaiStore) {
  return {
    targets: ready(ofAtom(store, openTargetsAtom)),
    choose: (kind: "directory" | "file", id: string) =>
      store.set(
        kind === "directory"
          ? workspaceOpenTargetPreferenceAtom
          : fileOpenTargetPreferenceAtom,
        id,
      ),
    requestAccess: () => store.set(requestLocalHostDaemonAccessAtom),
  };
}
