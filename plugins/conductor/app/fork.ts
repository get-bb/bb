import { toast } from "sonner";
import type {
  ExperimentalMessageActionItemInput,
  ExperimentalThread,
  PluginProvidersState,
} from "@get-bb/plugin-sdk/app";

const WORKTREE_PROVIDER_ID = "git-worktree";

export function canForkThread(
  thread: ExperimentalThread,
  { providers }: PluginProvidersState,
): boolean {
  return (
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    providers.some(
      (provider) =>
        provider.id === thread.providerId && provider.capabilities.supportsFork,
    )
  );
}

export async function forkToNewWorkspace(
  context: Pick<
    ExperimentalMessageActionItemInput<PluginProvidersState>,
    "thread" | "message" | "sdk" | "navigate"
  >,
): Promise<void> {
  const { sdk, navigate } = context;
  const source = context.thread;
  const environmentId = source.environmentId;
  const environment =
    environmentId === null
      ? null
      : await sdk.environments.get({ environmentId });
  try {
    const fork = await sdk.threads.fork({
      sourceThreadId: source.id,
      sourceSeqEnd: context.message.sourceSeqEnd,
      ...(source.title === null ? {} : { title: source.title }),
      environment: {
        type: "provider",
        environmentProviderId: WORKTREE_PROVIDER_ID,
        ...(environment === null
          ? {}
          : {
              machine: { type: "existing", hostId: environment.hostId },
            }),
        inputs: {},
      },
    });
    navigate.toThread(fork.id);
  } catch (error) {
    toast.error(
      error instanceof Error
        ? `Could not fork to a new workspace: ${error.message}`
        : "Could not fork to a new workspace.",
    );
  }
}
