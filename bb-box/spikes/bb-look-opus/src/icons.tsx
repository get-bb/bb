// Hugeicons (free, stroke-rounded), the set both BB and bb box draw with, at BB's stroke width.
import {
  AddCircleIcon,
  Archive03Icon,
  ArrowLeft02Icon,
  Home01Icon,
  Note01Icon,
  UnfoldMoreIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CommandLineIcon,
  ComputerTerminal01Icon,
  Copy01Icon,
  DashboardSquare01Icon,
  Delete02Icon,
  File01Icon,
  FileEditIcon,
  GithubIcon,
  InformationCircleIcon,
  Key01Icon,
  LaptopIcon,
  Mic01Icon,
  MoreHorizontalIcon,
  PlugSocketIcon,
  PlusSignCircleIcon,
  Search01Icon,
  ServerStack01Icon,
  Settings01Icon,
  SidebarLeftIcon,
  SidebarRightIcon,
  Upload01Icon,
  UserMultipleIcon,
  BubbleChatIcon,
  CornerDownLeftIcon,
  PlusSignIcon,
  Folder01Icon,
  Logout01Icon,
  PencilEdit02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

const icon = (glyph: IconSvgElement, defaultSize = 16) =>
  function Icon({ size = defaultSize }: { readonly size?: number }) {
    return (
      <HugeiconsIcon
        icon={glyph}
        size={size}
        strokeWidth={1.75}
        className="bbl-icon"
        aria-hidden
      />
    );
  };

export const Icons = {
  agents: icon(BubbleChatIcon),
  apps: icon(DashboardSquare01Icon),
  archive: icon(Archive03Icon),
  backTo: icon(ArrowLeft02Icon),
  home: icon(Home01Icon),
  notes: icon(Note01Icon),
  unfold: icon(UnfoldMoreIcon, 14),
  back: icon(ArrowLeft01Icon),
  chevronDown: icon(ArrowDown01Icon, 12),
  copy: icon(Copy01Icon, 14),
  delete: icon(Delete02Icon),
  edit: icon(FileEditIcon, 14),
  file: icon(File01Icon, 14),
  folder: icon(Folder01Icon, 14),
  forward: icon(ArrowRight01Icon),
  github: icon(GithubIcon),
  info: icon(InformationCircleIcon),
  key: icon(Key01Icon),
  laptop: icon(LaptopIcon),
  machines: icon(LaptopIcon),
  mcp: icon(PlugSocketIcon),
  members: icon(UserMultipleIcon),
  mic: icon(Mic01Icon),
  more: icon(MoreHorizontalIcon),
  newThread: icon(PlusSignCircleIcon),
  plus: icon(AddCircleIcon),
  rename: icon(PencilEdit02Icon),
  search: icon(Search01Icon),
  send: icon(CornerDownLeftIcon),
  attach: icon(PlusSignIcon),
  add: icon(PlusSignIcon),
  server: icon(ServerStack01Icon),
  settings: icon(Settings01Icon),
  sidebar: icon(SidebarLeftIcon),
  panel: icon(SidebarRightIcon),
  signOut: icon(Logout01Icon),
  terminal: icon(CommandLineIcon, 14),
  terminalApp: icon(ComputerTerminal01Icon),
  upload: icon(Upload01Icon),
};
