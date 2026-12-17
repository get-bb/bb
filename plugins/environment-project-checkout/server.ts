import { setTimeout as delay } from "node:timers/promises";
import { definePlugin, type Context } from "@get-bb/plugin-sdk/next";
import type {
  PluginEnvironmentProviderCreateContext,
  PluginEnvironmentProviderCreateResult,
  PluginEnvironmentProviderProgress,
} from "@get-bb/plugin-sdk/environment-provider";
import { reportHostProgress } from "bb-environment-provider-host/progress";
import { z } from "zod";
import {
  checkoutBranchSelectionSchema,
  checkoutHostContract,
  checkoutHostSignals,
  type CheckoutBranch,
  type CheckoutBranchSelection,
} from "./contract.js";
import { PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";

const ATTACH_TIMEOUT_MS = 15 * 60 * 1000;
const LIST_PAGE_SIZE = 500;
const LIVE_THREAD_STATUSES = new Set([
  "starting",
  "active",
  "idle",
  "stopping",
]);
const LIVE_THREAD_MESSAGE =
  "Cannot checkout branch while another thread is using this checkout";
const DETACHED_MESSAGE = "Checkout blocked while HEAD is detached";
const UNBORN_MESSAGE = "Checkout blocked before the first commit";
const CONFLICTS_MESSAGE = "Checkout blocked by unresolved conflicts";
const DIRTY_MESSAGE = "Checkout blocked by uncommitted changes";

export const checkoutInputsSchema = z.object({
  path: z.string().min(1).optional(),
  branch: checkoutBranchSelectionSchema.optional(),
});

type CheckoutOperation = Pick<
  PluginEnvironmentProviderCreateContext<{ projectCheckout: true }, undefined>,
  "attempt" | "host" | "pathKey" | "projectCheckout" | "report" | "signal"
>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const inject = ["environmentProviders", "environments", "threads"] as const;
export default definePlugin({ inject, apply: checkoutPlugin });

function checkoutPlugin(ctx: Context<typeof inject>) {
  const host = ctx.remote.host(checkoutHostContract, checkoutHostSignals);
  const reports = new Map<string, PluginEnvironmentProviderProgress>();

  host.onSignal("progress", (event) => {
    const report = reports.get(event.payload.operationId);
    if (report !== undefined) reportHostProgress(report, event.payload);
  });

  async function listEnvironmentsAtPath(args: {
    hostId: string;
    path: string;
  }) {
    const environments: Awaited<ReturnType<typeof ctx.environments.list>> = [];
    for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
      const page = await ctx.environments.list({
        hostId: args.hostId,
        path: args.path,
        limit: LIST_PAGE_SIZE,
        offset,
      });
      environments.push(...page);
      if (page.length < LIST_PAGE_SIZE) return environments;
    }
  }

  async function liveThreadUsesPath(args: {
    hostId: string;
    path: string;
  }): Promise<boolean> {
    for (const row of await listEnvironmentsAtPath(args)) {
      for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
        const threads = await ctx.threads.list({
          environmentId: row.id,
          archived: false,
          limit: LIST_PAGE_SIZE,
          offset,
        });
        if (threads.some((thread) => LIVE_THREAD_STATUSES.has(thread.status))) {
          return true;
        }
        if (threads.length < LIST_PAGE_SIZE) break;
      }
    }
    return false;
  }

  async function branchSwitchBlocker(args: {
    hostId: string;
    path: string;
    branch: CheckoutBranchSelection;
  }): Promise<string | null> {
    let inspection;
    try {
      inspection = await host.inspectCheckout(
        { path: args.path },
        { hostId: args.hostId },
      );
    } catch {
      return null;
    }
    if (!inspection.isGitRepo) {
      return null;
    }
    const { checkout, operation } = inspection;
    if (
      args.branch.kind === "existing" &&
      (checkout.kind === "branch" || checkout.kind === "unborn") &&
      checkout.branchName === args.branch.name
    ) {
      return null;
    }
    switch (checkout.kind) {
      case "branch":
        break;
      case "detached":
        return DETACHED_MESSAGE;
      case "unborn":
        return UNBORN_MESSAGE;
      case "unknown":
        return null;
    }
    if (operation.kind !== "none" && operation.hasConflicts) {
      return CONFLICTS_MESSAGE;
    }
    if (operation.kind !== "none") {
      return `Checkout blocked by an in-progress ${operation.kind}`;
    }
    if (inspection.hasUncommittedChanges) {
      return DIRTY_MESSAGE;
    }
    return null;
  }

  async function foreignEnvironmentAtPath(args: {
    hostId: string;
    path: string;
  }): Promise<string | null> {
    const rows = await listEnvironmentsAtPath(args);
    const environment = rows.find(
      (row) =>
        row.status !== "destroyed" &&
        row.environmentProviderId !== null &&
        row.environmentProviderId !== PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
    );
    return environment?.id ?? null;
  }

  async function attachWorkspace(
    context: CheckoutOperation,
    target: {
      path: string;
      branch: CheckoutBranch | null;
      mergeBaseBranch?: string | null;
    },
  ): Promise<PluginEnvironmentProviderCreateResult> {
    const hostId = context.host.id;
    const { path, branch, mergeBaseBranch } = target;
    const operationId = `${context.pathKey}#${context.attempt}`;
    reports.set(operationId, context.report);
    try {
      const result = await host.attach(
        { operationId, path, branch },
        { hostId, signal: context.signal, timeoutMs: ATTACH_TIMEOUT_MS },
      );
      if (result.status === "failed") {
        return { status: "failed", message: result.message };
      }
      return {
        status: "created",
        path: result.path,
        ...(branch === null
          ? {}
          : { mergeBaseBranch: mergeBaseBranch ?? result.mergeBaseBranch }),
        ownsPath:
          result.path === context.projectCheckout.path &&
          context.projectCheckout.ownsPath,
      };
    } catch (error) {
      if (context.signal.aborted) throw error;
      return { status: "failed", message: errorMessage(error) };
    } finally {
      reports.delete(operationId);
    }
  }

  ctx.environmentProviders.register({
    apiVersion: 2,
    id: PROJECT_CHECKOUT_ENVIRONMENT_PROVIDER_ID,
    displayName: "Project checkout",
    description: "Work in a project checkout on this machine.",
    icon: "Folder",
    requires: { projectCheckout: true },
    inputs: checkoutInputsSchema,
    policy: { retireGraceMs: null },
    locate: ({ inputs, projectCheckout }) => ({
      path: inputs.path ?? projectCheckout.path,
      reuse: inputs.branch === undefined,
    }),
    async validate(context) {
      const branch = context.inputs.branch;
      const path = context.inputs.path ?? context.projectCheckout.path;
      const foreignEnvironmentId = await foreignEnvironmentAtPath({
        hostId: context.host.id,
        path,
      });
      if (foreignEnvironmentId !== null) {
        return {
          action: "refuse",
          message: `This directory belongs to another environment. To reuse it with bb thread spawn, pass --environment ${foreignEnvironmentId} without --machine or --host.`,
        };
      }
      if (branch === undefined) {
        return { action: "accept" };
      }
      if (await liveThreadUsesPath({ hostId: context.host.id, path })) {
        return { action: "refuse", message: LIVE_THREAD_MESSAGE };
      }
      const blocker = await branchSwitchBlocker({
        hostId: context.host.id,
        path,
        branch,
      });
      return blocker === null
        ? { action: "accept" }
        : { action: "refuse", message: blocker };
    },
    async create(context) {
      const branchInput = context.inputs.branch;
      const path = context.inputs.path ?? context.projectCheckout.path;
      if (branchInput === undefined) {
        return attachWorkspace(context, { path, branch: null });
      }
      if (branchInput.kind === "existing") {
        return attachWorkspace(context, {
          path,
          branch: { kind: "existing", name: branchInput.name },
        });
      }
      return attachWorkspace(context, {
        path,
        branch: {
          kind: "new",
          name: await context.branchName(),
          baseBranch: branchInput.baseBranch,
        },
      });
    },
    async restore(context) {
      const path = context.inputs.path ?? context.projectCheckout.path;
      if (context.inputs.branch === undefined) {
        return attachWorkspace(context, { path, branch: null });
      }
      const branchName = context.previous.environment.branchName;
      if (branchName === null) {
        return {
          status: "failed",
          message:
            "The removed checkout had no branch checked out, so there is no branch to restore it on.",
        };
      }
      return attachWorkspace(context, {
        path,
        branch: { kind: "existing", name: branchName },
        mergeBaseBranch: context.previous.environment.mergeBaseBranch,
      });
    },
    async remove() {
      return { status: "removed" };
    },
  });
}
