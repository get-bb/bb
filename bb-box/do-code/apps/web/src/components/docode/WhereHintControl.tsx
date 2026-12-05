// do-code: where a new thread would work, on the new-thread composer: one control in the chin
// under the message box that says a project and a computer, or "Agent decides". It offers the
// person's computers (`machines.list`, read again when Machines says one changed) and the
// projects their threads worked on lately. A computer picked puts the thread on it with its
// first message; a project is a hint for the model (doCodeWhere.ts). A person with no computer
// to work on (none paired or shared, or only the server's own where it is turned off) is told
// so, "No computer", and offered Machines' page to connect one.
import { CheckIcon, LaptopIcon, MapPinIcon, SparklesIcon } from "~/lib/icons";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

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
  whereAmong,
  subscribeWhereHint,
  whereLabel,
  whereOfPair,
  whereOfProject,
  whereOnComputer,
  whereRecents,
  writeWhereHint,
  type WhereComputer,
  type WhereHint,
} from "../../doCodeWhere";
import { thisPage } from "../../page";
import { useComputersSeen } from "../../state/computers";
import { useThreadShells } from "../../state/entities";
import { useApiQuery } from "./api";
import { computerNote, type Machine } from "./MachinesModel";
import { openComputers } from "./openComputers";
import { usePeopleOwnThreads } from "./people/hooks";
import { usePeople } from "./people/store";
import { RepositoryTile } from "./RepositoryTile";

/**
 * The person's computers, as `machines.list` lists them for her: read when the composer opens and
 * again when Machines says one of them changed (named, shared, online or offline). Undefined
 * until it answers.
 */
function useWhereMachines(): ReadonlyArray<Machine> | undefined {
  const seen = useComputersSeen();
  const listed = useApiQuery(
    `where-computers:${seen}`,
    async () =>
      (
        (await thisPage().call("machines.list", {})) as {
          machines: ReadonlyArray<Machine>;
        }
      ).machines,
    { keepAcrossKeys: true },
  );
  return listed.data;
}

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
  return (
    <CheckIcon aria-label="Chosen" role="img" className="size-3.5 shrink-0" />
  );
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
  const kept = useWhereHint();
  const listed = useWhereMachines();
  // One where nothing runs (the server's own, turned off) is not offered.
  const machines = useMemo(
    () => listed?.filter((machine) => machine.off === undefined),
    [listed],
  );
  const computers = useMemo<ReadonlyArray<WhereComputer> | undefined>(
    () => machines?.map((machine) => ({ id: machine.id, name: machine.name })),
    [machines],
  );
  // Known to have none: nothing to decide, and where to get one.
  const none = computers !== undefined && computers.length === 0;
  const pair = openComputers();
  // Under each computer, whose it is where it is not hers, and whether it is offline (as
  // Machines' page and the thread's card say).
  const people = usePeople();
  const me = people.me?.id ?? null;
  const about = useMemo(
    () =>
      new Map(
        (machines ?? []).map((machine) => [
          machine.id,
          {
            note: computerNote(machine, me, people.members),
            offline: machine.online === false,
          },
        ]),
      ),
    [machines, me, people.members],
  );
  // A computer no longer theirs to use is not offered, nor kept: the agent decides then. One
  // renamed is said by its name now.
  const where = useMemo(() => whereAmong(kept, computers), [kept, computers]);
  useEffect(() => {
    if (!sameKept(kept, where)) writeWhereHint(where);
  }, [kept, where]);
  // A teammate's thread that this person only reads is not one of their agents.
  const threads = usePeopleOwnThreads(useThreadShells());
  const recents = useMemo(
    () => whereRecents(threads, computers ?? []),
    [threads, computers],
  );
  const now = Date.now();
  const choose = (next: WhereHint | null) => writeWhereHint(next);
  const label =
    where !== null ? whereLabel(where) : none ? "No computer" : "Agent decides";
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
            <RepositoryTile
              name={where.repository}
              className="size-3.5 shrink-0"
            />
          ) : null}
          {where === null ? (
            <span data-composer-control-label>{label}</span>
          ) : (
            <>
              {where.repository !== undefined ? (
                <span
                  data-composer-control-label
                  className="min-w-0 max-w-60 truncate"
                >
                  {where.repository}
                </span>
              ) : null}
              {where.repository !== undefined && where.machine !== undefined ? (
                <span className="opacity-70">on</span>
              ) : null}
              {where.machine !== undefined ? (
                <>
                  <ComposerControlIcon icon={LaptopIcon} size={size} />
                  <span
                    data-composer-control-label
                    className="min-w-0 max-w-60 truncate"
                  >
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
                    id: `${pair.repository}\n${pair.computer.id}`,
                    attributes: { "data-where-pair": whereLabel(hint) },
                    onClick: () => choose(hint),
                    label: (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <RepositoryTile
                          name={pair.repository}
                          className="size-4 shrink-0"
                        />
                        <span className="min-w-0 truncate">
                          {pair.repository}
                        </span>
                        <span className="text-muted-foreground">on</span>
                        <LaptopIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 truncate">
                          {pair.computer.name}
                        </span>
                      </span>
                    ),
                    endContent: (
                      <span className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {about.get(pair.computer.id)?.offline
                            ? "Offline"
                            : ago(pair.usedAt, now)}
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
                      <RepositoryTile
                        name={project.repository}
                        className="size-4 shrink-0"
                      />
                      <span className="min-w-0 truncate">
                        {project.repository}
                      </span>
                      {project.remote !== undefined ? (
                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                          {project.remote}
                        </span>
                      ) : null}
                    </span>
                  ),
                  ...(where?.repository === project.repository
                    ? { endContent: <Chosen /> }
                    : {}),
                })),
              },
            ]
          : []),
        ...(recents.computers.length > 0
          ? [
              {
                kind: "actions" as const,
                id: "computer",
                title: "Computer",
                actions: recents.computers.map((computer) => ({
                  id: computer.id,
                  attributes: { "data-where-computer": computer.name },
                  onClick: () =>
                    choose(whereOnComputer(where, computer, recents)),
                  icon: LaptopIcon,
                  label: computer.name,
                  ...(about.get(computer.id)?.note === undefined
                    ? {}
                    : { description: about.get(computer.id)?.note }),
                  ...(where?.machineId === computer.id
                    ? { endContent: <Chosen /> }
                    : {}),
                })),
              },
            ]
          : []),
        none
          ? {
              kind: "actions",
              id: "none",
              actions: [
                {
                  id: "pair",
                  attributes: { "data-where-connect": "" },
                  onClick: pair ?? (() => {}),
                  isDisabled: pair === null,
                  icon: LaptopIcon,
                  label: "Connect a computer",
                  description: "In Machines. Until then nothing runs",
                },
              ],
            }
          : {
              kind: "actions",
              id: "none",
              actions: [
                {
                  id: "none",
                  attributes: { "data-where-none": "" },
                  onClick: () => choose(null),
                  icon: SparklesIcon,
                  label: "Agent decides",
                  description: "It picks the computer",
                  ...(where === null ? { endContent: <Chosen /> } : {}),
                },
              ],
            },
      ]}
    />
  );
}

/** Whether a kept choice is the same as it would be kept again: nothing to write. */
const sameKept = (a: WhereHint | null, b: WhereHint | null) =>
  JSON.stringify(a) === JSON.stringify(b);
