const SF_SYMBOL_BY_ICON: Readonly<Record<string, string>> = {
  Archive: "archivebox",
  ArchiveRestore: "arrow.uturn.backward.circle",
  Bell: "bell",
  BellDot: "bell.badge",
  Check: "checkmark",
  Columns2: "rectangle.split.2x1",
  Copy: "doc.on.doc",
  Edit: "pencil",
  Folder: "folder",
  GitBranch: "arrow.triangle.branch",
  GitPullRequest: "arrow.triangle.pull",
  LayoutList: "list.bullet.rectangle",
  Link: "link",
  Mail: "envelope.badge",
  MailOpen: "envelope.open",
  Megaphone02: "megaphone",
  MessageSquarePlus: "plus.bubble",
  MoreHorizontal: "ellipsis",
  Notification: "bell",
  PanelLeft: "sidebar.left",
  PanelRight: "sidebar.right",
  Pin: "pin",
  PinOff: "pin.slash",
  Play: "play",
  Plus: "plus",
  RotateCcw: "arrow.counterclockwise",
  SectionMove: "folder",
  Settings: "gearshape",
  Share: "square.and.arrow.up",
  Sparkles: "sparkles",
  Star: "star",
  Trash2: "trash",
};

const FALLBACK_SF_SYMBOL = "circle";

const SF_SYMBOL_PATTERN = /^[a-z0-9.]{1,96}$/u;

export function resolveMenuSfSymbol(
  icon: string | undefined,
  override: string | undefined,
): string | undefined {
  if (override !== undefined && SF_SYMBOL_PATTERN.test(override)) {
    return override;
  }
  return icon === undefined ? undefined : SF_SYMBOL_BY_ICON[icon];
}

export function resolveSfSymbol(
  icon: string,
  override: string | undefined,
): string {
  if (override !== undefined && SF_SYMBOL_PATTERN.test(override)) {
    return override;
  }
  return SF_SYMBOL_BY_ICON[icon] ?? FALLBACK_SF_SYMBOL;
}
