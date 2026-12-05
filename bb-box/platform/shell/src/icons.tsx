// The shell's few icons: Hugeicons (free, stroke-rounded), the set Agents' web app draws with,
// under the names it gives them there (apps/web/src/lib/icons.tsx), drawn at one stroke width.
import {
  Search01Icon,
  UserMultipleIcon,
  DashboardSquare01Icon,
  Key01Icon,
  PlugSocketIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Upload01Icon,
  GithubIcon as GithubGlyph,
  LogOutIcon as LogOutGlyph,
  SettingsIcon as SettingsGlyph,
  PaintBoardIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const icon = (glyph: IconSvgElement) =>
  function Icon() {
    return (
      <HugeiconsIcon icon={glyph} size={16} data-app-icon="" aria-hidden />
    );
  };

export const GithubIcon = icon(GithubGlyph);
export const LogOutIcon = icon(LogOutGlyph);
export const SettingsIcon = icon(SettingsGlyph);
export const SearchIcon = icon(Search01Icon);
export const MembersIcon = icon(UserMultipleIcon);
export const AppsIcon = icon(DashboardSquare01Icon);
export const KeyIcon = icon(Key01Icon);
export const AppearanceIcon = icon(PaintBoardIcon);
export const McpIcon = icon(PlugSocketIcon);
export const BackIcon = icon(ArrowLeft01Icon);
export const ForwardIcon = icon(ArrowRight01Icon);
export const UploadIcon = icon(Upload01Icon);
