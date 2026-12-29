import { useEffect } from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import type { Host } from "@bb/domain";
import { machineAttentionIssue } from "@bb/shared-ui/machine-status";
import { createJsonLocalStorage } from "@/lib/browser-storage";

const acknowledgedIssuesAtom = atomWithStorage<string[]>(
  "bb.sidebar.machineAttentionAcknowledged",
  [],
  createJsonLocalStorage<string[]>(
    (value): value is string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string"),
  ),
  { getOnInit: true },
);

export function useMachineAttention(hosts: Host[], isLoading: boolean) {
  const [acknowledged, setAcknowledged] = useAtom(acknowledgedIssuesAtom);
  const issues = hosts.flatMap((host) => {
    const issue = machineAttentionIssue(host);
    return issue === null ? [] : [issue];
  });

  useEffect(() => {
    if (isLoading || hosts.length === 0) return;
    const remaining = acknowledged.filter((key) =>
      issues.some((issue) => issue.key === key),
    );
    if (remaining.length !== acknowledged.length) {
      setAcknowledged(remaining);
    }
  }, [acknowledged, hosts.length, isLoading, issues, setAcknowledged]);

  return {
    label: issues.every((issue) => acknowledged.includes(issue.key))
      ? null
      : issues.length === 1
        ? issues[0]!.label
        : issues.every((issue) => issue.offline)
          ? "Machines offline"
          : `${issues.length} machines need attention`,
    acknowledge: () => setAcknowledged(issues.map((issue) => issue.key)),
  };
}
