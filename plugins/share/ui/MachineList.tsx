import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { useChange, type Machine, type ThreadMachines } from "../people";

export const WHOEVER_JOINS = "whoever opens the invite link";

const shownMachines = ({ chosen, suggested }: ThreadMachines): Machine[] =>
  chosen.length > 0 ? chosen : suggested;

const listed = (names: readonly string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(names);

function Consequence({
  machines,
  names,
  viewers,
}: {
  machines: readonly Machine[];
  names: readonly string[];
  viewers: boolean;
}) {
  const who =
    names.length === 0 ? "Everyone who can write here" : listed(names);
  if (machines.length === 0)
    return (
      <p className="text-xs text-warning" role="note">
        {names.length === 0
          ? "None yet. The agents here can't run commands once someone else can write."
          : `None, so the agents here can't run commands while ${who} can write.`}
      </p>
    );
  return (
    <p className="text-sm" role="note">
      <span className="font-medium">
        {names[0] === WHOEVER_JOINS ? who.replace(/^w/u, "W") : who}
      </span>{" "}
      can run any command on{" "}
      <span className="font-medium">
        {listed(machines.map(({ name }) => name))}
      </span>
      , through the agents here.
      {viewers ? " Viewers can't." : null}
    </p>
  );
}

export function MachineList({
  threadId,
  machines,
  here,
  mayChange,
  names,
  joining,
  viewers,
}: {
  threadId: string;
  machines: ThreadMachines;
  here: readonly Machine[];
  mayChange: boolean;
  names: readonly string[];
  joining: boolean;
  viewers: boolean;
}) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const fixed = [
    ...new Map(
      [...here, ...(joining ? [] : machines.always)].map((machine) => [
        machine.id,
        machine,
      ]),
    ).values(),
  ];
  const shown = shownMachines(machines);
  const picked = shown.filter(
    ({ id }) => !fixed.some((machine) => machine.id === id),
  );
  const all = [...fixed, ...picked];
  const more = machines.available.filter(
    ({ id }) => !all.some((machine) => machine.id === id),
  );
  const choose = (next: readonly Machine[]) =>
    void change(() =>
      sharing.setMachines({ threadId, hostIds: next.map(({ id }) => id) }),
    );
  return (
    <section
      aria-label="Machines everyone here can use"
      className="space-y-2.5 border-t border-border pt-4"
    >
      <h3 className="text-sm font-medium">Machines everyone here can use</h3>
      {all.length === 0 && !mayChange ? null : (
        <ul className="flex flex-wrap items-center gap-1.5">
          {fixed.map(({ id, name }) => (
            <li
              key={id}
              className="flex h-7 items-center rounded-full bg-muted px-3 text-xs"
            >
              {name}
            </li>
          ))}
          {picked.map(({ id, name }) => (
            <li
              key={id}
              className="flex h-7 items-center gap-1 rounded-full bg-muted pl-3 text-xs"
            >
              <span className={mayChange ? undefined : "pr-3"}>{name}</span>
              {mayChange ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${name}`}
                  className="flex size-7 items-center justify-center rounded-full text-subtle-foreground hover:text-foreground"
                  onClick={() =>
                    choose(shown.filter((machine) => machine.id !== id))
                  }
                >
                  <Icon name="X" className="size-3" />
                </button>
              ) : null}
            </li>
          ))}
          {mayChange && more.length > 0 ? (
            <li>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    className="h-7 rounded-full border-dashed px-3 text-xs font-normal text-subtle-foreground"
                  >
                    <Icon name="Plus" className="size-3" />
                    Add machine
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-56">
                  {more.map((machine) => (
                    <DropdownMenuItem
                      key={machine.id}
                      onSelect={() => choose([...shown, machine])}
                    >
                      <span className="truncate">{machine.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ) : null}
        </ul>
      )}
      <Consequence machines={all} names={names} viewers={viewers} />
    </section>
  );
}
