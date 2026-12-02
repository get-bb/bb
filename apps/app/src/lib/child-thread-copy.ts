import { getUiLocale } from "@/lib/ui-i18n";

export const CHILD_THREAD_NOUN = "child thread";

export function childThreadNoun(count: number): string {
  return count === 1 ? CHILD_THREAD_NOUN : `${CHILD_THREAD_NOUN}s`;
}

export function formatChildThreadCount(count: number): string {
  if (getUiLocale() === "ja") return `${count}件の子スレッド`;
  return `${count} ${childThreadNoun(count)}`;
}
