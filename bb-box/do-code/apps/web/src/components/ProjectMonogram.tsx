import { cn } from "~/lib/utils";

const monogramSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export function ProjectMonogram({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string | undefined;
}) {
  // Wrapped like the emoji and Lucide branches so the monogram sits where an
  // <img> favicon would. Menu items, buttons and the like pull every bare svg
  // in with [&_svg]:-mx-0.5 to trim the padding stroke icons carry, and this
  // tile has no such padding. do-code: in the neutral tint of the composer's chips, never a
  // colour of its own (no blue anywhere).
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center",
        className,
      )}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] bg-muted font-mono text-foreground select-none",
        )}
      >
        <text
          x="8"
          y="10.8"
          textAnchor="middle"
          fill="currentColor"
          className="font-mono"
          fontSize="8.25"
          fontWeight="700"
          textLength={
            Array.from(monogramSegmenter.segment(text)).length === 1 ? 6 : 12
          }
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}
