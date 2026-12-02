// The shell's few icons: Hugeicons (free, stroke-rounded), the set Do Code's web app draws with,
// under the names it gives them there (apps/web/src/lib/icons.tsx), drawn at one stroke width.
import {
  CheckIcon as CheckGlyph,
  CopyIcon as CopyGlyph,
  LogOutIcon as LogOutGlyph,
  SettingsIcon as SettingsGlyph,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const icon = (glyph: IconSvgElement) =>
  function Icon() {
    return <HugeiconsIcon icon={glyph} size={16} data-app-icon="" aria-hidden />;
  };

export const CheckIcon = icon(CheckGlyph);
export const CopyIcon = icon(CopyGlyph);
export const LogOutIcon = icon(LogOutGlyph);
export const SettingsIcon = icon(SettingsGlyph);
