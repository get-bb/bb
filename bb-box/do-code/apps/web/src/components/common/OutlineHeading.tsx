import {
  Heading,
  type HeadingLevel,
  type HeadingProps,
} from "@astryxdesign/core/Heading";

/**
 * An Astryx Heading whose element (h1–h6) is its place in the page's outline, drawn with another
 * level's look. Astryx's own `accessibilityLevel` keeps the element and sets `aria-level`, which
 * tools that read the element's level (Playwright among them) do not see.
 */
export function OutlineHeading({
  level,
  look,
  style,
  ...props
}: Omit<HeadingProps, "accessibilityLevel"> & { readonly look: HeadingLevel }) {
  return (
    <Heading
      level={level}
      style={{
        fontSize: `var(--text-heading-${look}-size)`,
        lineHeight: `var(--text-heading-${look}-leading)`,
        fontWeight: `var(--text-heading-${look}-weight)`,
        ...style,
      }}
      {...props}
    />
  );
}
