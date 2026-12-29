import { useMutation, useQuery } from "@tanstack/react-query";
import { System } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";

const STATUS_FRESH_MS = 30_000;

export function useCliCommandStatus() {
  const { cli } = useService(System);
  return useQuery({
    queryKey: ["cli", "command"],
    queryFn: ({ signal }) => cli.status({ signal }),
    refetchOnWindowFocus: false,
    staleTime: STATUS_FRESH_MS,
  });
}

export function useCliSkillsStatus() {
  const { cli } = useService(System);
  return useQuery({
    queryKey: ["cli", "skills"],
    queryFn: ({ signal }) => cli.skillsStatus({ signal }),
    refetchOnWindowFocus: false,
    staleTime: STATUS_FRESH_MS,
  });
}

export function useChangeCliCommand() {
  const { cli } = useService(System);
  return useMutation({
    meta: { errorMessage: "Failed to change the bb CLI install." },
    mutationFn: (change: "install" | "remove") =>
      change === "install" ? cli.install() : cli.remove(),
  });
}

export function useInstallCliSkills() {
  const { cli } = useService(System);
  return useMutation({
    meta: { errorMessage: "Failed to install the bb CLI skills." },
    mutationFn: (args: { hostIds: string[] }) => cli.installSkills(args),
  });
}
