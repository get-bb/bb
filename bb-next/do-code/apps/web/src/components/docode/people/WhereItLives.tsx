/**
 * do-code: who sees a new thread, at the right of the new thread's header: everyone in the
 * workspace, or only its person (private). Not drawn for someone with no team.
 */
import { LockIcon, UsersIcon } from "~/lib/icons";
import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  type ComposerControlSize,
} from "~/components/chat/ComposerControl";
import { ChoiceMenu } from "../../common/ChoiceMenu";
import { useEffect } from "react";
import { homeOfDraft, pinDraftHome, setDraftHome, teamsOf, usePeople } from "./store";

/** `size` is the size of the composer row's other controls, which this one is drawn as. */
export function WhereItLives({
  draftThreadId,
  size = "sm",
}: {
  draftThreadId: string;
  size?: ComposerControlSize;
}) {
  const people = usePeople();
  const teams = teamsOf(people);
  const inTeam = people.ready && teams.length > 0;
  // The draft keeps what it shows from here on: another tab's choice is for its own drafts.
  useEffect(() => {
    if (inTeam) pinDraftHome(draftThreadId);
  }, [draftThreadId, inTeam]);
  if (!inTeam) return null;
  const home = homeOfDraft(people, draftThreadId);
  const setHome = (next: typeof home) => setDraftHome(draftThreadId, next);
  // One workspace: the platform's. A home said before there was one is that workspace.
  const team = teams.find((candidate) => candidate.id === home.workspaceId) ?? teams[0]!;
  const hidden = home.private;
  return (
    <ChoiceMenu
      alignment="end"
      renderTrigger={(props) => (
        <ComposerControl
          {...props}
          size={size}
          className="aria-expanded:bg-accent"
          data-people-home={team.name}
          data-people-private={hidden ? "" : undefined}
          aria-label="Who sees this thread"
        >
          <ComposerControlIcon icon={hidden ? LockIcon : UsersIcon} size={size} />
          <span data-composer-control-label className="max-w-32 truncate">
            {hidden ? "Private" : team.name}
          </span>
          <ComposerControlChevron size={size} />
        </ComposerControl>
      )}
      groups={[
        {
          kind: "choice" as const,
          id: "who",
          label: "Who sees it",
          value: hidden ? "private" : "team",
          hasCloseOnSelect: false,
          onChange: (value: string) =>
            void setHome({ workspaceId: team.id, private: value === "private" }),
          options: [
            { value: "team", label: `Everyone in ${team.name}` },
            { value: "private", label: "Private" },
          ],
        },
      ]}
    />
  );
}
