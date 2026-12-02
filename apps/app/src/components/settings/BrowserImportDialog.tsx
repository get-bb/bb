import { useEffect, useRef, useState } from "react";
import type { BbDesktopBrowserApi } from "@bb/desktop-contract";
import {
  isRetryableDesktopBrowserImportReason,
  type DesktopBrowserImportOutcome,
  type DesktopBrowserImportSource,
} from "@bb/host-daemon-contract";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { cn } from "@bb/shared-ui/lib/utils";
import { BrowserSourceIcon } from "./BrowserSourceIcon";
import { getUiLocale } from "@/lib/ui-i18n";
import {
  canCloseDialog,
  failedDialogStep,
  desktopBrowserImportFailureMessage,
  formatCookieCount,
  initialDialogStep,
  preferredSourceProfileDirectory,
  refreshedDialogStep,
  type BrowserImportDialogStep,
} from "./browser-import-wizard";

export interface BrowserImportDialogProps {
  source: DesktopBrowserImportSource;
  desktopBrowser: BbDesktopBrowserApi;
  onClose: () => void;
  onImported: (
    source: DesktopBrowserImportSource,
    profileName: string,
    outcome: DesktopBrowserImportOutcome & { ok: true },
  ) => void;
}

const TILE_CLASS =
  "flex w-full items-center gap-2.5 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-state-hover";
const TILE_SELECTED_CLASS =
  "border-surface-selected-border bg-surface-selected";
const TILE_IDLE_CLASS = "border-border";

export function BrowserImportDialog({
  source: initialSource,
  desktopBrowser,
  onClose,
  onImported,
}: BrowserImportDialogProps) {
  const [source, setSource] = useState(initialSource);
  const [step, setStep] = useState<BrowserImportDialogStep>(() =>
    initialDialogStep(initialSource),
  );
  const [sourceProfileDirectory, setSourceProfileDirectory] = useState<
    string | null
  >(() => preferredSourceProfileDirectory(null, initialSource));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const selectedProfile = source.profiles.find(
    (profile) => profile.directory === sourceProfileDirectory,
  );

  const runImport = () => {
    if (
      sourceProfileDirectory === null ||
      selectedProfile === undefined ||
      !desktopBrowser.importCookies
    ) {
      setStep({ step: "blocked", reason: "unknownSourceProfile" });
      return;
    }
    const profileName = selectedProfile.name;
    setStep({ step: "importing" });
    desktopBrowser
      .importCookies({
        sourceId: source.id,
        sourceProfileDirectory,
      })
      .then((outcome) => {
        if (!mounted.current) return;
        if (outcome.ok) {
          onImported(source, profileName, outcome);
          onClose();
          return;
        }
        setStep(failedDialogStep(outcome.reason));
      })
      .catch(() => {
        if (mounted.current) setStep({ step: "blocked", reason: "readFailed" });
      });
  };

  const recheck = () => {
    if (!desktopBrowser.listImportSources) return;
    const previous = step;
    setStep({ step: "checking" });
    desktopBrowser
      .listImportSources()
      .then((result) => {
        if (!mounted.current) return;
        const refreshed = result.sources.find(
          (candidate) => candidate.id === source.id,
        );
        if (refreshed) {
          setSource(refreshed);
          setSourceProfileDirectory((current) =>
            preferredSourceProfileDirectory(current, refreshed),
          );
        }
        setStep(refreshedDialogStep(refreshed, previous));
      })
      .catch(() => {
        if (mounted.current) setStep({ step: "blocked", reason: "readFailed" });
      });
  };

  const closable = canCloseDialog(step);
  const title = (text: string) => (
    <DialogTitle className="flex items-center gap-2.5">
      <BrowserSourceIcon source={source} className="size-5 rounded-[5px]" />
      {text}
    </DialogTitle>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && closable) onClose();
      }}
    >
      <DialogContent
        hideCloseButton={!closable}
        onEscapeKeyDown={(event) => {
          if (!closable) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (!closable) event.preventDefault();
        }}
      >
        {step.step === "fullDiskAccess" ? (
          <>
            <DialogHeader>
              {title(
                getUiLocale() === "ja"
                  ? `${source.name}のフルディスクアクセスを許可`
                  : `Allow Full Disk Access for ${source.name}`,
              )}
              <DialogDescription>
                {getUiLocale() === "ja" ? (
                  <>
                    {source.name}
                    はCookieを保護フォルダーに保存しています。「システム設定」→「プライバシーとセキュリティ」でbbのフルディスクアクセスをオンにしてから戻ってください。インポート後に再びオフにできます。
                  </>
                ) : (
                  <>
                    {source.name} keeps its cookies in a protected folder. Turn
                    on Full Disk Access for BB in System Settings → Privacy
                    &amp; Security, then come back. You can turn it off again
                    after the import.
                  </>
                )}
              </DialogDescription>
            </DialogHeader>
            {step.checked ? (
              <p className="text-xs text-destructive-text">
                Full Disk Access is still off. macOS may require quitting and
                reopening BB before the grant applies.
              </p>
            ) : null}
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              {desktopBrowser.openFullDiskAccessSettings ? (
                <Button
                  variant="outline"
                  onClick={() => desktopBrowser.openFullDiskAccessSettings?.()}
                >
                  Open System Settings
                </Button>
              ) : null}
              <Button onClick={recheck}>I've turned it on</Button>
            </DialogFooter>
          </>
        ) : step.step === "checking" ? (
          <DialogHeader>
            {title(
              getUiLocale() === "ja"
                ? `${source.name}を確認中…`
                : `Checking ${source.name}…`,
            )}
            <DialogDescription>This only takes a moment.</DialogDescription>
          </DialogHeader>
        ) : step.step === "importing" ? (
          <DialogHeader>
            {title(
              getUiLocale() === "ja"
                ? `${source.name}からインポート中…`
                : `Importing from ${source.name}…`,
            )}
            <DialogDescription>
              Reading and decrypting cookies. macOS may ask for Keychain access.
            </DialogDescription>
          </DialogHeader>
        ) : step.step === "blocked" ? (
          <>
            <DialogHeader>
              {title(
                getUiLocale() === "ja"
                  ? `${source.name}からインポートできません`
                  : `Can't import from ${source.name}`,
              )}
              <DialogDescription>
                {desktopBrowserImportFailureMessage(step.reason)}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              {isRetryableDesktopBrowserImportReason(step.reason) ? (
                <Button onClick={recheck}>
                  {step.reason === "browserRunning"
                    ? "I've quit it"
                    : "Try again"}
                </Button>
              ) : null}
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              {title(
                getUiLocale() === "ja"
                  ? `${source.name}からインポート`
                  : `Import from ${source.name}`,
              )}
              <DialogDescription>
                Which profile's cookies should be copied into the BB browser?
              </DialogDescription>
            </DialogHeader>
            <div
              role="radiogroup"
              aria-label="Source profile"
              className="flex flex-col gap-1.5"
            >
              {source.profiles.map((profile) => {
                const selected = profile.directory === sourceProfileDirectory;
                return (
                  <button
                    key={profile.directory}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={cn(
                      TILE_CLASS,
                      selected ? TILE_SELECTED_CLASS : TILE_IDLE_CLASS,
                    )}
                    onClick={() => setSourceProfileDirectory(profile.directory)}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                        selected ? "border-foreground" : "border-border",
                      )}
                    >
                      {selected ? (
                        <span className="size-1.5 rounded-full bg-foreground" />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">
                        {profile.name}
                      </span>
                      {profile.cookieCount !== undefined ? (
                        <span className="block text-xs text-subtle-foreground">
                          {formatCookieCount(profile.cookieCount)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-subtle-foreground">
              {getUiLocale() === "ja" ? (
                <>
                  インポート中は{source.name}
                  を終了したままにしてください。macOSが暗号化キーへのキーチェーンアクセスを求める場合は「許可」を選択してください。
                </>
              ) : (
                <>
                  {source.name} must stay closed during the import. macOS may
                  ask for Keychain access to its encryption key; choose Allow.
                </>
              )}
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                onClick={runImport}
                disabled={sourceProfileDirectory === null}
              >
                {selectedProfile?.cookieCount !== undefined
                  ? getUiLocale() === "ja"
                    ? `${formatCookieCount(selectedProfile.cookieCount)}をインポート`
                    : `Import ${formatCookieCount(selectedProfile.cookieCount)}`
                  : getUiLocale() === "ja"
                    ? "インポート"
                    : "Import"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
