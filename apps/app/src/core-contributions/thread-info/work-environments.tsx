import type {
  ExperimentalEnvironment,
  ExperimentalThreadContextCardProps,
  ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk";
import {
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useEnvironment as useEnvironment,
  experimental_useThread as useThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb/shared-ui/icon";
import { InfoListRow } from "@bb/shared-ui/info-list-row";

const SECTION_LABEL = "Worktrees";
const NO_WORK_ENVIRONMENTS: readonly string[] = [];

function workEnvironmentTitle(environment: ExperimentalEnvironment): string {
  const place =
    environment.host === null
      ? environment.path
      : environment.path === null
        ? environment.host.name
        : `${environment.host.name}: ${environment.path}`;
  return place ?? environment.workspaceTag;
}

function useWorkEnvironmentIds(threadId: string): readonly string[] {
  return useThread(threadId).thread?.workEnvironmentIds ?? NO_WORK_ENVIRONMENTS;
}

function State({ label }: { label: string | null }) {
  return label === null ? null : (
    <span className="shrink-0 text-muted-foreground">{label}</span>
  );
}

function CardRow({ environmentId }: { environmentId: string }) {
  const { environment } = useEnvironment(environmentId);
  if (environment === null) return null;
  return (
    <li className="list-none" data-work-environment={environmentId}>
      <ThreadContextCardRow
        icon="GitBranch"
        label={environment.workspaceTag}
        title={workEnvironmentTitle(environment)}
        trailing={<State label={environment.unavailableLabel} />}
      />
    </li>
  );
}

function CardSection({ threadId }: ExperimentalThreadContextCardProps) {
  const environmentIds = useWorkEnvironmentIds(threadId);
  if (environmentIds.length === 0) return null;
  return (
    <InfoSection label={SECTION_LABEL} count={environmentIds.length}>
      <InfoList
        items={environmentIds}
        getKey={(environmentId) => environmentId}
        limit={4}
        renderItem={(environmentId) => (
          <CardRow environmentId={environmentId} />
        )}
      />
    </InfoSection>
  );
}

function InfoRow({ environmentId }: { environmentId: string }) {
  const { environment } = useEnvironment(environmentId);
  if (environment === null) return null;
  return (
    <span className="contents" data-work-environment={environmentId}>
      <InfoListRow
        leading={
          <span className="flex items-center text-subtle-foreground [&_[data-icon-root]]:size-3">
            <Icon name="GitBranch" aria-hidden />
          </span>
        }
        name={environment.workspaceTag}
        title={workEnvironmentTitle(environment)}
        target={null}
        trailing={<State label={environment.unavailableLabel} />}
      />
    </span>
  );
}

function InfoTabSection({ threadId }: ExperimentalThreadInfoProps) {
  const environmentIds = useWorkEnvironmentIds(threadId);
  if (environmentIds.length === 0) return null;
  return (
    <InfoSection label={SECTION_LABEL} count={environmentIds.length}>
      <InfoList
        items={environmentIds}
        getKey={(environmentId) => environmentId}
        renderItem={(environmentId) => (
          <InfoRow environmentId={environmentId} />
        )}
      />
    </InfoSection>
  );
}

export default { CardSection, InfoTabSection };
