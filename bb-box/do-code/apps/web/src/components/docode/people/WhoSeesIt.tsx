/**
 * do-code: who sees a new thread, at the right of the new thread's header: everyone here, who
 * read it (shared, as every thread starts), or only its person (private). Chosen for this
 * draft's thread alone; only its person ever writes in it.
 */
import { LockIcon, UsersIcon } from "~/lib/icons";
import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  type ComposerControlSize,
} from "~/components/chat/ComposerControl";
import { ChoiceMenu } from "../../common/ChoiceMenu";
import { privateOfDraft, setDraftPrivate, usePeople } from "./store";
import { SHARE_CHOICES } from "./ThreadPeople";

/** `size` is the size of the composer row's other controls, which this one is drawn as. */
export function WhoSeesIt({
  draftThreadId,
  size = "sm",
}: {
  draftThreadId: string;
  size?: ComposerControlSize;
}) {
  const people = usePeople();
  if (!people.ready) return null;
  const hidden = privateOfDraft(people, draftThreadId);
  return (
    <ChoiceMenu
      alignment="end"
      renderTrigger={(props) => (
        <ComposerControl
          {...props}
          size={size}
          className="aria-expanded:bg-accent"
          data-people-private={hidden ? "" : undefined}
          aria-label="Who sees this thread"
        >
          <ComposerControlIcon
            icon={hidden ? LockIcon : UsersIcon}
            size={size}
          />
          <span data-composer-control-label className="max-w-32 truncate">
            {hidden ? "Private" : "Shared"}
          </span>
          <ComposerControlChevron size={size} />
        </ComposerControl>
      )}
      groups={[
        {
          kind: "choice" as const,
          id: "who",
          label: "Who sees it",
          value: hidden ? "private" : "shared",
          hasCloseOnSelect: false,
          onChange: (value: string) =>
            setDraftPrivate(draftThreadId, value === "private"),
          options: SHARE_CHOICES.map((choice) => ({
            value: choice.which,
            label: choice.label,
            description: choice.says,
          })),
        },
      ]}
    />
  );
}
