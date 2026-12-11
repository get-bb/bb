import {
  ProjectGitRemoteDialogContent,
  type ProjectGitRemoteDialogTarget,
} from "./ProjectGitRemoteDialog";
import { PROJECT_IDS } from "../../../.ladle/story-fixtures";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";
import { DialogStage } from "../../../.ladle/story-dialog-stage";

export default {
  title: "dialogs/Project Git Remote",
};

const noop = () => {};

const withRemote: ProjectGitRemoteDialogTarget = {
  id: PROJECT_IDS.bb,
  currentGitRemoteUrl: "git@github.com:get-bb/bb.git",
};

const withoutRemote: ProjectGitRemoteDialogTarget = {
  id: PROJECT_IDS.ingest,
  currentGitRemoteUrl: null,
};

export function Overview() {
  return (
    <StoryCard>
      <StoryRow label="with remote" hint="prefilled URL and a remove action">
        <DialogStage>
          <ProjectGitRemoteDialogContent
            target={withRemote}
            pending={false}
            errorMessage={null}
            onCancel={noop}
            onEdit={noop}
            onSave={noop}
          />
        </DialogStage>
      </StoryRow>
      <StoryRow label="no remote" hint="empty input, no remove action">
        <DialogStage>
          <ProjectGitRemoteDialogContent
            target={withoutRemote}
            pending={false}
            errorMessage={null}
            onCancel={noop}
            onEdit={noop}
            onSave={noop}
          />
        </DialogStage>
      </StoryRow>
      <StoryRow label="pending" hint="save in flight — controls disabled">
        <DialogStage>
          <ProjectGitRemoteDialogContent
            target={withRemote}
            pending
            errorMessage={null}
            onCancel={noop}
            onEdit={noop}
            onSave={noop}
          />
        </DialogStage>
      </StoryRow>
      <StoryRow label="save failed" hint="server error under the input">
        <DialogStage>
          <ProjectGitRemoteDialogContent
            target={withRemote}
            pending={false}
            errorMessage="Project not found"
            onCancel={noop}
            onEdit={noop}
            onSave={noop}
          />
        </DialogStage>
      </StoryRow>
    </StoryCard>
  );
}
