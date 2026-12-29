import type { AppDefaultKeybindings, AppKeybindingOverrides } from "@bb/domain";
import type {
  ExperimentalDesktopBrowserImportOutcome,
  ExperimentalDesktopBrowserImportSources,
} from "@bb/server-contract";
import type { Observable } from "./client.js";
import type { Snapshot } from "./internal/snapshot.js";

/** A value that this browser always knows, so it never waits. */
export interface LocalValue<T> {
  observe(): Observable<{ readonly status: "ready"; readonly data: T }>;
}
/** A choice that is kept in this browser. */
export interface LocalChoice<T> extends LocalValue<T> {
  set(value: T): void;
}
interface Followed<T> {
  observe(): Observable<Snapshot<T>>;
}

export interface LocalOption {
  readonly key: string;
  readonly title: string;
  readonly description: string;
}
/** Which plugin, or bb itself, draws one part of the app. */
export interface PluginChoice {
  readonly id: string;
  readonly group: "interface" | "fileOpeners" | "markdown";
  readonly label: string;
  readonly description: string | null;
  /** The name of the menu, for a screen reader. */
  readonly menuLabel: string;
  readonly options: readonly LocalOption[];
  /** The `key` of the option that counts now. */
  readonly selected: string;
}

export interface FooterItemChoice {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  /** A mask to draw in place of `icon`. */
  readonly iconUrl: string | null;
  readonly shown: boolean;
  /** False when the footer has no room for one more. */
  readonly canShow: boolean;
}

export interface OpenTarget {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  /** An image to draw in place of `icon`. */
  readonly imageUrl: string | null;
}
export interface OpenTargetChoice {
  readonly options: readonly OpenTarget[];
  /** What opens now. Not among the options when the person's app is gone. */
  readonly selected: OpenTarget | null;
}
/** The apps on the device of the person, and the one that opens a folder or a file. */
export interface OpenTargets {
  readonly access:
    | "available"
    | "denied"
    | "permission-required"
    | "unavailable"
    | "unsupported";
  readonly connected: boolean;
  readonly directory: OpenTargetChoice;
  readonly file: OpenTargetChoice;
}

export interface CommandGroup {
  readonly label: string;
  readonly commands: readonly {
    readonly command: AppKeybindingOverrides[number]["command"];
    readonly label: string;
    readonly description: string;
  }[];
}
/** Everything that can have a shortcut. */
export interface Commands {
  readonly groups: readonly CommandGroup[];
  /** The shortcuts that plugins ask for. Those of bb are in the system config. */
  readonly pluginDefaults: AppDefaultKeybindings;
  /** The commands of plugins that ship with bb. */
  readonly bundled: ReadonlySet<AppKeybindingOverrides[number]["command"]>;
}

export type BrowserImportSource =
  ExperimentalDesktopBrowserImportSources["sources"][number];
export type BrowserImportOutcome = ExperimentalDesktopBrowserImportOutcome;
export interface BrowserImportRecord {
  readonly at: number;
  readonly profileName: string;
  readonly imported: number;
  readonly skipped: number;
  readonly skippedDomains: readonly string[];
}
export type BrowserImportRecords = Readonly<
  Partial<Record<BrowserImportSource["id"], BrowserImportRecord>>
>;
/** Copies cookies from another browser into the one of the desktop app. */
export interface BrowserImport {
  listSources(): Promise<{ readonly sources: BrowserImportSource[] }>;
  importCookies?(input: {
    readonly sourceId: BrowserImportSource["id"];
    readonly sourceProfileDirectory: string;
  }): Promise<BrowserImportOutcome>;
  openFullDiskAccessSettings?(): void;
  /** What was imported last, by browser. */
  readonly records: LocalChoice<BrowserImportRecords>;
}

/**
 * What a person chose for this browser or this device. The app and the settings
 * pages follow the same values, so both change at once.
 */
export interface LocalSettings {
  readonly isDesktop: boolean;
  /** Whether bb can open a web page inside its window. */
  readonly hasAppBrowser: boolean;
  /** Whether someone other than the owner of this bb is looking. */
  readonly isMember: LocalValue<boolean>;
  readonly goToNewThread: LocalChoice<boolean>;
  readonly openLinksInAppBrowser: LocalChoice<boolean>;
  readonly rewriteLocalhostLinks: LocalChoice<boolean>;
  readonly dimInactiveSplits: LocalChoice<boolean>;
  readonly colorScheme: LocalChoice<"light" | "dark" | "system">;
  /** The device id of a microphone. Null is the one of the system. */
  readonly microphone: LocalChoice<string | null>;
  /** The kinds of links that open another app without asking. */
  readonly appLinks: Followed<readonly string[]> & {
    revoke(scheme: string): Promise<void>;
  };
  /** The picture that the browser tab shows, without its color. */
  readonly faviconUrl: string;
  readonly palettePreview: {
    /** Get palettes ready, so that `show` is instant. */
    prepare(themeIds: readonly string[]): void;
    /** Show a palette without saving it. Null goes back to the saved one. */
    show(themeId: string | null): void;
  };
  readonly pluginChoices: Followed<readonly PluginChoice[]> & {
    choose(id: string, option: string): void;
  };
  readonly sidebarFooter: Followed<readonly FooterItemChoice[]> & {
    setShown(id: string, shown: boolean): void;
    /** Put an item in the place of another one. */
    move(id: string, overId: string): void;
  };
  readonly openTargets: Followed<OpenTargets> & {
    choose(kind: "directory" | "file", id: string): void;
    /** Ask the browser for access to bb on this device. */
    requestAccess(): Promise<boolean>;
  };
  readonly commands: Followed<Commands>;
  /** Null outside the desktop app. */
  readonly browserImport: BrowserImport | null;
}
