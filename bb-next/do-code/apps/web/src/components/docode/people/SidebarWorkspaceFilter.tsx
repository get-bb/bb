/**
 * do-code: the sidebar's filter by workspace (All, Personal, each team), for someone in a team, who
 * has more than one workspace; and for everyone, the threads installed plugins set going out of
 * sight, which no list shows otherwise.
 */
import { IconButton } from "@astryxdesign/core/IconButton";
import { ListFilterIcon } from "~/lib/icons";
import { ChoiceMenu } from "../../common/ChoiceMenu";
import { showHiddenThreads, useHiddenThreads } from "../hiddenThreads";
import { setSidebarFilter, sidebarFilterOf, teamsOf, usePeople } from "./store";

export function SidebarWorkspaceFilter() {
  const people = usePeople();
  const hidden = useHiddenThreads();
  const teams = teamsOf(people);
  if (!people.ready) return null;
  const filter = sidebarFilterOf(people);
  const name = hidden.showing
    ? "Plugin threads"
    : filter === "all" || teams.length === 0
      ? null
      : filter === "personal"
        ? "Personal"
        : (teams.find((team) => team.id === filter)?.name ?? null);
  const label = name === null ? "Filter threads" : `Filter threads: ${name}`;
  return (
    <ChoiceMenu
      placement="below"
      alignment="end"
      menuWidth={208}
      renderTrigger={(trigger) => (
        <IconButton
          {...trigger}
          label={label}
          tooltip={label}
          variant="ghost"
          size="sm"
          data-people-filter={name ?? "All"}
          data-filter-active={name === null ? undefined : ""}
          // do-code: a filter that is set tints the icon, and keeps it in sight.
          className={name === null ? undefined : "text-(--color-text-accent)"}
          icon={<ListFilterIcon className="size-4" />}
        />
      )}
      groups={[
        ...(teams.length === 0
          ? []
          : [
              {
                kind: "choice" as const,
                id: "workspace",
                label: "Show threads of",
                value: hidden.showing ? "" : filter,
                onChange: (value: string) => {
                  showHiddenThreads(false);
                  setSidebarFilter(value);
                },
                options: [
                  { value: "all", label: "All workspaces" },
                  { value: "personal", label: "Personal" },
                  ...teams.map((team) => ({ value: team.id, label: team.name })),
                ],
              },
            ]),
        {
          kind: "check" as const,
          id: "plugin-threads",
          label: "Plugin threads",
          checked: hidden.showing,
          onChange: (checked: boolean) => showHiddenThreads(checked),
          attributes: { "data-hidden-threads-filter": "" },
        },
      ]}
    />
  );
}
