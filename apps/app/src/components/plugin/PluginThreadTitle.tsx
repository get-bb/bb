import type { PluginThreadTitleProps } from "@get-bb/plugin-sdk";
import { ThreadTitleMentions } from "@/components/mentions/ThreadTitleMentions";
import { useSidebarThreadEntry } from "@/lib/sidebar-thread-entries";
import { getThreadDisplayTitle } from "@/lib/thread-title";

export function PluginThreadTitle({ threadId }: PluginThreadTitleProps) {
  const entry = useSidebarThreadEntry(threadId);
  if (entry === null) return null;
  return <ThreadTitleMentions title={getThreadDisplayTitle(entry)} />;
}
