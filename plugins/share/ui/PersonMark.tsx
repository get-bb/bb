import { cn } from "@/lib/utils";
import { usePeople } from "../people";

const COLORS = [
  "bg-blue-500/20",
  "bg-green-500/20",
  "bg-pink-500/20",
  "bg-amber-500/20",
  "bg-violet-500/20",
  "bg-cyan-500/20",
];

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/u);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : [words[0]];
  return letters
    .map((word) => [...(word ?? "")][0] ?? "")
    .join("")
    .toUpperCase();
}

export function PersonMark({
  person: { id, name },
  small = false,
}: {
  person: { id: string; name: string };
  small?: boolean;
}) {
  const place = usePeople().findIndex((other) => other.id === id);
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-medium text-foreground",
        small ? "size-4 text-2xs" : "size-7 text-xs",
        COLORS[Math.max(0, place) % COLORS.length],
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
