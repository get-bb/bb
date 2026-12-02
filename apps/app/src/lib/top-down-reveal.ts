import { useEffect, useState } from "react";
import { ORDERED_REVEAL_BOUND_MS, type RevealEntry } from "@/lib/lazy-parts";

export function planTopDownReveal(
  sections: readonly RevealEntry[],
  memory: { shown: ReadonlySet<string>; expired: boolean },
): boolean[] {
  let open = true;
  return sections.map((section) => {
    const visible = open || memory.shown.has(section.key);
    if (!section.ready && !memory.expired) open = false;
    return visible;
  });
}

const NO_KEYS: ReadonlySet<string> = new Set();

export function useRevealDeadline(
  waiting: boolean,
  boundMs: number = ORDERED_REVEAL_BOUND_MS,
): boolean {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setExpired(true), boundMs);
    return () => clearTimeout(timer);
  }, [waiting, boundMs]);
  return expired;
}

export function useTopDownReveal(
  sections: readonly RevealEntry[],
  boundMs: number = ORDERED_REVEAL_BOUND_MS,
): boolean[] {
  const expired = useRevealDeadline(
    sections.some((section) => !section.ready),
    boundMs,
  );
  const [shown, setShown] = useState<ReadonlySet<string>>(NO_KEYS);
  const plan = planTopDownReveal(sections, { shown, expired });
  const newlyShown = sections.filter(
    (section, index) => plan[index] && !shown.has(section.key),
  );
  if (newlyShown.length > 0) {
    setShown(new Set([...shown, ...newlyShown.map((section) => section.key)]));
  }
  return plan;
}
