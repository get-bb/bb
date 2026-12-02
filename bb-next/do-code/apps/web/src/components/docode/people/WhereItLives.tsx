/**
 * do-code: where a new thread lives, at the right of the new thread's header: one of the person's
 * workspaces and, in a team, whether teammates see it. Not drawn for someone with no team.
 */
import { LockIcon, UserIcon, UsersIcon } from "~/lib/icons";
import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  type ComposerControlSize,
} from "~/components/chat/ComposerControl";
import { ChoiceMenu } from "../../common/ChoiceMenu";
import { useEffect } from "react";
import { homeOfDraft, pinDraftHome, setDraftHome, teamsOf, usePeople } from "./store";

const PERSONAL = "personal";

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
  const team = teams.find((candidate) => candidate.id === home.workspaceId);
  const hidden = team !== undefined && home.private;
  return (
    <ChoiceMenu
      alignment="end"
      renderTrigger={(props) => (
        <ComposerControl
          {...props}
          size={size}
          className="aria-expanded:bg-accent"
          data-people-home={team?.name ?? "Personal"}
          aria-label="Where this thread lives"
        >
          <ComposerControlIcon
            icon={team === undefined ? UserIcon : hidden ? LockIcon : UsersIcon}
            size={size}
          />
          <span data-composer-control-label className="max-w-32 truncate">
            {team?.name ?? "Personal"}
          </span>
          {hidden ? (
            <span data-composer-control-label className="text-muted-foreground">
              · Private
            </span>
          ) : null}
          <ComposerControlChevron size={size} />
        </ComposerControl>
      )}
      groups={[
        {
          kind: "choice",
          id: "where",
          label: "Where it lives",
          value: team?.id ?? PERSONAL,
          hasCloseOnSelect: false,
          onChange: (value) =>
            void setHome({
              workspaceId: value === PERSONAL ? null : value,
              private: value === PERSONAL ? false : home.private,
            }),
          options: [
            { value: PERSONAL, label: "Personal" },
            ...teams.map((candidate) => ({ value: candidate.id, label: candidate.name })),
          ],
        },
        ...(team === undefined
          ? []
          : [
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
            ]),
      ]}
    />
  );
}
