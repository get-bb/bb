import { Composer } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import {
  DetailRow,
  machineIconName,
  ProviderIcon,
  useEnvironment,
  useEnvironmentProviders,
  type ThreadInfoProps,
} from "@get-bb/plugin/ui";
import { useThread } from "../use-thread.js";
import { Icon } from "@bb/shared-ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";

const DETAIL_ROW_ICON_CLASS =
  "size-(--bb-detail-row-icon-size) min-h-0 min-w-0 shrink-0 text-subtle-foreground";

export default function EnvironmentRow({
  threadId,
  environment: threadEnvironment,
}: ThreadInfoProps) {
  const environment = useEnvironment(threadEnvironment?.id ?? "").data;
  const thread = useThread(threadId);
  const environmentProviders = useEnvironmentProviders();
  const composer = useService(Composer);
  if (environment === undefined || thread === null) return null;
  const provider =
    environment.environmentProviderId === null
      ? null
      : (environmentProviders.providers.find(
          (candidate) => candidate.id === environment.environmentProviderId,
        ) ?? null);
  const showCreateThreadButton =
    environment.hostLifecycle === "active" &&
    environment.status === "ready" &&
    environment.path !== null;
  return (
    <DetailRow
      label={
        provider !== null ? (
          <span className="flex items-center gap-1.5">
            <ProviderIcon
              providerKind="environment"
              provider={provider}
              fallback="Zap"
              className={DETAIL_ROW_ICON_CLASS}
            />
            <span className="min-w-0 truncate">Environment</span>
          </span>
        ) : (
          "Environment"
        )
      }
      icon={
        provider !== null
          ? undefined
          : (environment.host?.icon ??
            machineIconName({ kind: null, os: null }))
      }
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 truncate" title={environment.label}>
          {environment.label}
        </span>
        {showCreateThreadButton ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="New thread in environment"
                onClick={() => {
                  composer.open({
                    projectId: thread.projectId,
                    environmentId: environment.id,
                    placement: {
                      sectionId: thread.sectionId,
                      pinned: thread.pinnedAt !== null,
                    },
                    focusPrompt: true,
                  });
                }}
                className="inline-flex shrink-0 items-center justify-center rounded-md p-0.5 text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon
                  name="MessageSquarePlus"
                  className="size-3 shrink-0 max-md:pointer-coarse:size-4"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>New thread in environment</TooltipContent>
          </Tooltip>
        ) : null}
      </span>
    </DetailRow>
  );
}
