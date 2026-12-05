import { HugeiconsIcon } from "@hugeicons/react";
import {
  BotIcon,
  LaptopIcon,
  BlocksIcon,
  SettingsIcon,
  PanelRightIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  PlusIcon,
  FolderIcon,
  ArchiveIcon,
  Sun01Icon,
  Moon02Icon,
  KeyRoundIcon,
  GithubIcon,
  LinkIcon,
  PackageIcon,
  MonitorIcon,
  ServerIcon,
  CopyIcon,
  GitBranchIcon,
  CircleCheckIcon,
  CommandLineIcon,
  FileTextIcon,
  SparklesIcon,
  CornerDownLeftIcon,
  Mic01Icon,
  MoreHorizontalIcon,
  UserGroupIcon,
  MailIcon,
  ShieldCheckIcon,
} from "@hugeicons/core-free-icons";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState } from "react";
const icons = {
  agents: BotIcon,
  machines: LaptopIcon,
  apps: BlocksIcon,
  settings: SettingsIcon,
  pane: PanelRightIcon,
  chat: MessageCircleIcon,
  thread: MessageSquareTextIcon,
  left: ChevronLeftIcon,
  right: ChevronRightIcon,
  down: ChevronDownIcon,
  plus: PlusIcon,
  folder: FolderIcon,
  archive: ArchiveIcon,
  sun: Sun01Icon,
  moon: Moon02Icon,
  key: KeyRoundIcon,
  github: GithubIcon,
  link: LinkIcon,
  package: PackageIcon,
  monitor: MonitorIcon,
  server: ServerIcon,
  copy: CopyIcon,
  branch: GitBranchIcon,
  check: CircleCheckIcon,
  terminal: CommandLineIcon,
  file: FileTextIcon,
  spark: SparklesIcon,
  send: CornerDownLeftIcon,
  mic: Mic01Icon,
  more: MoreHorizontalIcon,
  people: UserGroupIcon,
  mail: MailIcon,
  shield: ShieldCheckIcon,
};
export type Glyph = keyof typeof icons;
export function I({ name, size = 16 }: { name: Glyph; size?: number }) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      size={size}
      strokeWidth={1.6}
      aria-hidden
    />
  );
}
export function IB({
  icon,
  label,
  onClick,
  active = false,
}: {
  icon: Glyph;
  label: string;
  onClick?: () => void;
  active?: boolean;
}) {
  return (
    <Tooltip content={label}>
      <IconButton
        size="sm"
        variant={active ? "secondary" : "ghost"}
        label={label}
        icon={<I name={icon} />}
        onClick={onClick}
      />
    </Tooltip>
  );
}
export function Btn({
  label,
  icon,
  onClick,
  primary = false,
}: {
  label: string;
  icon?: Glyph;
  onClick?: () => void;
  primary?: boolean;
}) {
  return (
    <Button
      size="sm"
      label={label}
      icon={icon && <I name={icon} size={14} />}
      variant={primary ? "primary" : "secondary"}
      onClick={onClick}
    />
  );
}
export function Field({
  label,
  placeholder,
  type = "text",
}: {
  label: string;
  placeholder?: string;
  type?: "text" | "email" | "password";
}) {
  const [v, set] = useState("");
  return (
    <TextInput
      label={label}
      placeholder={placeholder}
      type={type}
      autoComplete="off"
      value={v}
      onChange={set}
    />
  );
}
export function go(page: string) {
  location.hash = page;
}
export function SideLink({
  icon,
  label,
  to,
  selected = false,
  meta,
}: {
  icon: Glyph;
  label: string;
  to?: string;
  selected?: boolean;
  meta?: string;
}) {
  const content = (
    <>
      <I name={icon} />
      <span>{label}</span>
      {meta && <small>{meta}</small>}
    </>
  );
  return to ? (
    <a
      className={"side-link " + (selected ? "selected" : "")}
      href={"#" + to}
      aria-current={selected ? "page" : undefined}
    >
      {content}
    </a>
  ) : (
    <div className="side-link">{content}</div>
  );
}
