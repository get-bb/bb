// do-code: where a new thread would work, on the new-thread composer: one control in the chin
// under the message box that says a project and a computer, or "Agent decides". What it
// offers is what the person's threads worked on lately. The choice is a hint: it goes with
// the first message, the model is told it, and nothing is started or set by it
// (doCodeWhere.ts).
import { CheckIcon, CloudIcon, LaptopIcon, MapPinIcon, SparklesIcon } from "~/lib/icons";
import { useMemo, useState, useSyncExternalStore } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";

import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
} from "~/components/chat/ComposerControl";
import { composerFloatingLayerProps } from "~/components/chat/composerEventScope";
import { ComposerSurface } from "~/components/chat/ComposerSurface";
import { ChoiceMenu } from "~/components/common/ChoiceMenu";

import {
  readWhereHint,
  sameWhere,
  subscribeWhereHint,
  whereLabel,
  whereOfPair,
  whereOfProject,
  whereOnComputer,
  whereRecents,
  writeWhereHint,
  type WhereHint,
} from "../../doCodeWhere";
import { useThreadShells } from "../../state/entities";
import { usePeopleOwnThreads } from "./people/hooks";
import { RepositoryTile } from "./RepositoryTile";

/** The choice as it stands, followed: it is the browser's, so another tab's change is seen. */
export function useWhereHint(): WhereHint | null {
  return useSyncExternalStore(subscribeWhereHint, readWhereHint, () => null);
}

const ago = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
};

function Chosen() {
  return <CheckIcon aria-label="Chosen" role="img" className="size-3.5 shrink-0" />;
}

/**
 * The chin under a new thread's message box: the strip that joins the composer's surface, with
 * the "where" control at its start. There it has the width to say a project and a computer
 * whole.
 */
export function WhereHintChin() {
  return (
    <div className="pointer-events-auto">
      <ComposerSurface.ContextStrip
        data-where-hint-chin
        // Right against the message box's own row of controls: its control starts where that
        // row's first one does (the card's 10px inset), 4px under the card.
        className="gap-1 pt-1 text-xs font-normal text-muted-foreground"
      >
        <div className="flex min-h-7 min-w-0 flex-1 items-center gap-1">
          <WhereHintControl />
        </div>
      </ComposerSurface.ContextStrip>
    </div>
  );
}

/**
 * Drawn as the controls of the message box's own row are (the model, the access level): the
 * same size, tone and chevron on a wide screen, a size down on a phone.
 */
function WhereHintControl() {
  const size = useMediaQuery("max-sm") ? "xs" : "sm";
  const where = useWhereHint();
  // A teammate's thread that this person only reads is not one of their agents.
  const threads = usePeopleOwnThreads(useThreadShells());
  const recents = useMemo(() => whereRecents(threads), [threads]);
  const now = Date.now();
  const choose = (next: WhereHint | null) => writeWhereHint(next);
  const label = where === null ? "Agent decides" : whereLabel(where);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <ChoiceMenu
      placement="above"
      menuWidth={288}
      menuMaxHeight={480}
      // The menu stays in the page while closed; it is marked only while it is open.
      {...(menuOpen ? { "data-where-hint-menu": "" } : {})}
      onOpenChange={setMenuOpen}
      {...composerFloatingLayerProps}
      renderTrigger={(triggerProps) => (
        <ComposerControl
          {...triggerProps}
          size={size}
          className="min-w-0 max-w-full"
          data-where-hint={where === null ? "" : label}
          data-composer-context-control
          aria-label={`Where to work: ${label}`}
        >
          {where === null ? (
            <ComposerControlIcon icon={MapPinIcon} size={size} />
          ) : where.repository !== undefined ? (
            <RepositoryTile name={where.repository} className="size-3.5 shrink-0" />
          ) : null}
          {where === null ? (
            <span data-composer-control-label>Agent decides</span>
          ) : (
            <>
              {where.repository !== undefined ? (
                <span data-composer-control-label className="min-w-0 max-w-60 truncate">
                  {where.repository}
                </span>
              ) : null}
              {where.repository !== undefined &&
              (where.newSandbox === true || where.machine !== undefined) ? (
                <span className="opacity-70">on</span>
              ) : null}
              {where.newSandbox === true ? (
                <>
                  <ComposerControlIcon icon={CloudIcon} size={size} />
                  <span data-composer-control-label className="min-w-0 max-w-60 truncate">
                    a new sandbox
                  </span>
                </>
              ) : where.machine !== undefined ? (
                <>
                  <ComposerControlIcon icon={LaptopIcon} size={size} />
                  <span data-composer-control-label className="min-w-0 max-w-60 truncate">
                    {where.machine}
                  </span>
                </>
              ) : null}
            </>
          )}
          <ComposerControlChevron size={size} />
        </ComposerControl>
      )}
      groups={[
        ...(recents.pairs.length > 0
          ? [
              {
                kind: "actions" as const,
                id: "recent",
                title: "Recent",
                actions: recents.pairs.map((pair) => {
                  const hint = whereOfPair(pair);
                  return {
                    id: `${pair.repository}\n${pair.machine ?? ""}`,
                    attributes: { "data-where-pair": whereLabel(hint) },
                    onClick: () => choose(hint),
                    label: (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <RepositoryTile name={pair.repository} className="size-4 shrink-0" />
                        <span className="min-w-0 truncate">{pair.repository}</span>
                        <span className="text-muted-foreground">on</span>
                        {pair.machine === null ? (
                          <CloudIcon className="size-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <LaptopIcon className="size-4 shrink-0 text-muted-foreground" />
                        )}
                        <span className="min-w-0 truncate">{pair.machine ?? "a new sandbox"}</span>
                      </span>
                    ),
                    endContent: (
                      <span className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {ago(pair.usedAt, now)}
                        </span>
                        {sameWhere(where, hint) ? <Chosen /> : null}
                      </span>
                    ),
                  };
                }),
              },
            ]
          : []),
        ...(recents.projects.length > 0
          ? [
              {
                kind: "actions" as const,
                id: "project",
                title: "Project",
                actions: recents.projects.map((project) => ({
                  id: project.repository,
                  attributes: { "data-where-project": project.repository },
                  onClick: () => choose(whereOfProject(project)),
                  label: (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <RepositoryTile name={project.repository} className="size-4 shrink-0" />
                      <span className="min-w-0 truncate">{project.repository}</span>
                      {project.remote !== undefined ? (
                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                          {project.remote}
                        </span>
                      ) : null}
                    </span>
                  ),
                  ...(where?.repository === project.repository ? { endContent: <Chosen /> } : {}),
                })),
              },
            ]
          : []),
        {
          kind: "actions",
          id: "computer",
          title: "Computer",
          actions: [
            ...recents.computers.map((computer) => ({
              id: computer.machine,
              attributes: { "data-where-computer": computer.machine },
              onClick: () => choose(whereOnComputer(where, computer.machine, recents)),
              icon: LaptopIcon,
              label: computer.machine,
              ...(where?.machine === computer.machine ? { endContent: <Chosen /> } : {}),
            })),
            {
              id: "new-sandbox",
              attributes: { "data-where-computer": "new-sandbox" },
              onClick: () => choose(whereOnComputer(where, null, recents)),
              icon: CloudIcon,
              label: "A new sandbox",
              ...(where?.newSandbox === true ? { endContent: <Chosen /> } : {}),
            },
          ],
        },
        {
          kind: "actions",
          id: "none",
          actions: [
            {
              id: "none",
              attributes: { "data-where-none": "" },
              onClick: () => choose(null),
              icon: SparklesIcon,
              label: "Agent decides",
              description: "No hint",
              ...(where === null ? { endContent: <Chosen /> } : {}),
            },
          ],
        },
      ]}
    />
  );
}
