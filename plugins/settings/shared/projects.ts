import { useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID, type Host } from "@bb/domain";
import { Hosts, Projects } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import { useSidebarThreads } from "@get-bb/plugin/ui";

export function useProjects() {
  const all = useObserve(useService(Projects).observe());
  const projects = useMemo(
    () => all.data?.filter((project) => project.id !== PERSONAL_PROJECT_ID),
    [all.data],
  );
  return { projects, failed: all.status === "error" };
}

export type SettingsProject = NonNullable<
  ReturnType<typeof useProjects>["projects"]
>[number];

export function useThreadCounts(): ReadonlyMap<string, number> {
  const { threads } = useSidebarThreads();
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const { projectId } of threads)
      counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
    return counts;
  }, [threads]);
}

export function useMachines() {
  const all = useObserve(useService(Hosts).observe());
  return { hosts: all.data ?? undefined, failed: all.status === "error" };
}

export function lastingMachines(hosts: readonly Host[] | undefined): Host[] {
  return hosts?.filter((host) => host.type !== "ephemeral") ?? [];
}

export function formatGitRemote(url: string): string {
  const sshMatch = /^[^@]+@([^:]+):(.+?)(?:\.git)?$/.exec(url);
  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname.replace(/\.git$/, "")}`;
  } catch {
    return url;
  }
}

export function pluralize(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

export function useRenameProject() {
  const projects = useService(Projects);
  return useMutation({
    meta: { errorMessage: "Failed to update project." },
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      projects.update(id, { name }),
  });
}

export function useDeleteProject() {
  const projects = useService(Projects);
  return useMutation({
    meta: { errorMessage: "Failed to remove project." },
    mutationFn: async (projectId: string) => {
      await projects.delete(projectId);
    },
  });
}
