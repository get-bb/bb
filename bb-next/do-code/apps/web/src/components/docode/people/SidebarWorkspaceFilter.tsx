/**
 * do-code: the sidebar's filter by workspace (All, Personal, each team), for someone in a team, who
 * has more than one workspace.
 */
import { IconButton } from "@astryxdesign/core/IconButton";
import { ListFilterIcon } from "~/lib/icons";
import { ChoiceMenu } from "../../common/ChoiceMenu";
import { setSidebarFilter, sidebarFilterOf, teamsOf, usePeople } from "./store";

export function SidebarWorkspaceFilter() {
  const people = usePeople();
  const teams = teamsOf(people);
  if (!people.ready || teams.length === 0) return null;
  const filter = sidebarFilterOf(people);
  const name =
    filter === "all"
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
        {
          kind: "choice" as const,
          id: "workspace",
          label: "Show threads of",
          value: filter,
          onChange: (value: string) => setSidebarFilter(value),
          options: [
            { value: "all", label: "All workspaces" },
            { value: "personal", label: "Personal" },
            ...teams.map((team) => ({ value: team.id, label: team.name })),
          ],
        },
      ]}
    />
  );
}
