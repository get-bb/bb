import { validatePluginMachineProviderDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import type { MachineEnrollments } from "./enrollments.js";
import type { MachineEnrollmentService } from "./machine-services.js";
import {
  manualEnrollmentCommand,
  manualEnrollmentPowerShellCommand,
} from "./manual-enrollment-command.js";
import type {
  PluginMachineProviderBridge,
  PluginMachineProviderRecord,
} from "../plugins/plugin-machine-provider-registry.js";
import { invokePluginInline } from "../plugins/plugin-hook-registry.js";

export const MANUAL_PROVIDER_ID = "manual";
const MANUAL_PROVIDER_OWNER = "core";

export function createManualMachineProviderRecord(
  enrollments: MachineEnrollments,
): PluginMachineProviderRecord {
  return {
    pluginId: MANUAL_PROVIDER_OWNER,
    provider: validatePluginMachineProviderDeclaration({
      id: MANUAL_PROVIDER_ID,
      displayName: "Manual machine setup",
      description:
        "Run one command on a machine you already have to connect it to this server.",
      icon: "Terminal",
      async create(context) {
        context.signal.throwIfAborted();
        const resource = { key: context.key };
        await context.checkpoint(resource);
        context.report.step("Preparing machine enrollment");
        let hostName: string;
        try {
          const enrollment = await enrollments.prepare({
            key: context.key,
            signal: context.signal,
          });
          context.report.step("Run the enrollment command shown below");
          ({ hostName } = await enrollments.waitForConnection({
            enrollmentId: enrollment.id,
            timeoutMs: 15 * 60_000,
            signal: context.signal,
          }));
        } catch (error) {
          enrollments.clearPending(context.key);
          throw error;
        }
        context.report.step("Machine connected");
        return {
          status: "created",
          name: hostName,
          resource,
        };
      },
      async reconcileCleanup() {
        return { status: "removed" };
      },
      async remove(context) {
        context.report.step(
          `Uninstall the machine service with its original installer: install-machine.sh --uninstall --host-id ${context.hostId} (on Windows: node "%USERPROFILE%\\.bb-machines\\<server>\\install-machine-windows.mjs" --uninstall --host-id ${context.hostId})`,
        );
        return { status: "removed" };
      },
    }),
  };
}

export function withManualMachineProvider(
  bridge: PluginMachineProviderBridge,
  enrollments: MachineEnrollmentService,
): PluginMachineProviderBridge {
  const manual = createManualMachineProviderRecord(
    enrollments.forOwner(MANUAL_PROVIDER_OWNER),
  );
  return {
    decisionTimeoutMs: bridge.decisionTimeoutMs,
    listMachineProviders: () => [
      manual,
      ...bridge
        .listMachineProviders()
        .filter((record) => record.provider.id !== manual.provider.id),
    ],
    getMachineProvider: (id) =>
      id === manual.provider.id ? manual : bridge.getMachineProvider(id),
    async invokeProvider(record, label, run) {
      if (record.pluginId !== MANUAL_PROVIDER_OWNER)
        return bridge.invokeProvider(record, label, run);
      return invokePluginInline(run);
    },
  };
}

export async function manualHostCommand(
  enrollments: MachineEnrollmentService,
  hostId: string,
): Promise<{
  command: string;
  windowsCommand: string;
  expiresAt: number;
} | null> {
  const bootstrap = await enrollments.pendingBootstrapForHost({
    hostId,
    owner: MANUAL_PROVIDER_OWNER,
  });
  return bootstrap === null
    ? null
    : {
        command: manualEnrollmentCommand(bootstrap),
        windowsCommand: manualEnrollmentPowerShellCommand(bootstrap),
        expiresAt: bootstrap.expiresAt,
      };
}
