import { atomWithStorage } from "jotai/utils";
import type {
  BrowserImport,
  BrowserImportRecord,
  BrowserImportRecords,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { getDesktopBrowserApi } from "@/lib/bb-desktop";
import { createLocalStorageSyncStorage } from "@/lib/browser-storage";
import { ofAtom, ready, type JotaiStore } from "./observables";

export const BROWSER_IMPORT_RECORDS_STORAGE_KEY = "bb:browser-import:records";

export function parseBrowserImportRecords(
  raw: string | null,
): BrowserImportRecords {
  try {
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const records: Partial<Record<string, BrowserImportRecord>> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value !== "object" || value === null) continue;
      const record = value as Partial<BrowserImportRecord>;
      if (
        typeof record.at !== "number" ||
        typeof record.profileName !== "string" ||
        typeof record.imported !== "number" ||
        typeof record.skipped !== "number" ||
        !Array.isArray(record.skippedDomains)
      )
        continue;
      records[id] = {
        at: record.at,
        profileName: record.profileName,
        imported: record.imported,
        skipped: record.skipped,
        skippedDomains: record.skippedDomains.filter(
          (domain): domain is string => typeof domain === "string",
        ),
      };
    }
    return records as BrowserImportRecords;
  } catch {
    return {};
  }
}

export function createBrowserImport(store: JotaiStore): BrowserImport | null {
  const desktop = getDesktopBrowserApi();
  if (!desktop?.listImportSources) return null;
  const { listImportSources, importCookies, openFullDiskAccessSettings } =
    desktop;
  const recordsAtom = atomWithStorage<BrowserImportRecords>(
    BROWSER_IMPORT_RECORDS_STORAGE_KEY,
    {},
    createLocalStorageSyncStorage<BrowserImportRecords>({
      parse: parseBrowserImportRecords,
      serialize: (records) => JSON.stringify(records),
    }),
    { getOnInit: true },
  );
  const records = ready(ofAtom(store, recordsAtom));
  return {
    listSources: () => listImportSources.call(desktop),
    ...(importCookies && {
      importCookies: (input) => importCookies.call(desktop, input),
    }),
    ...(openFullDiskAccessSettings && {
      openFullDiskAccessSettings: () =>
        openFullDiskAccessSettings.call(desktop),
    }),
    records: {
      observe: () => records,
      set: (next) => store.set(recordsAtom, next),
    },
  };
}
