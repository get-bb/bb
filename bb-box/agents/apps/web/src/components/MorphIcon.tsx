import {
  MorphIcon as BaseMorphIcon,
  type MorphIconProps,
} from "morphicons/react";

// Hugeicons glyphs are drawn at a 1.5 stroke. Marked as the app's icons are (lib/icons.tsx), so
// index.css draws their lines at the same width whatever size they are.
export function MorphIcon({
  reducedMotion = "user",
  strokeWidth = 1.5,
  ...props
}: MorphIconProps) {
  return (
    <BaseMorphIcon
      data-app-icon=""
      reducedMotion={reducedMotion}
      strokeWidth={strokeWidth}
      {...props}
    />
  );
}
