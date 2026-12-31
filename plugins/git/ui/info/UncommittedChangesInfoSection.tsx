import { Ui } from "@get-bb/plugin";
import { type ThreadInfoProps } from "@get-bb/plugin/ui";
import {
  ChangedFilesList,
  ChangedFilesTally,
  selectChangedFilesSection,
  useChangedFileActions,
  type ChangedFileActions,
} from "../changed-files.js";
import { useGitStatus } from "../queries.js";
import type { WorkspaceStatus } from "../../contract.js";

export function UncommittedChangesSectionView({
  workspace,
  actions,
}: {
  workspace: WorkspaceStatus | undefined;
  actions: ChangedFileActions;
}) {
  const section = selectChangedFilesSection(workspace, "uncommitted");
  if (section === undefined) return null;
  return (
    <Ui.InfoSection
      label="Uncommitted files"
      count={section.stats.fileCount}
      trailing={<ChangedFilesTally section={section} />}
    >
      <ChangedFilesList section={section} actions={actions} />
    </Ui.InfoSection>
  );
}

function UncommittedChangesContent({
  environmentId,
}: {
  environmentId: string;
}) {
  const { workspace } = useGitStatus(environmentId);
  const actions = useChangedFileActions(environmentId);
  return (
    <UncommittedChangesSectionView workspace={workspace} actions={actions} />
  );
}

export function UncommittedChangesInfoSection({
  environment,
}: ThreadInfoProps) {
  return environment === null ? null : (
    <UncommittedChangesContent environmentId={environment.id} />
  );
}
