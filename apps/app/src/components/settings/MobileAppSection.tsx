import { PluginMobileSettingsSections } from "@/components/plugin/PluginSettingsSections";
import { MobilePlatformIcon } from "@bb/shared-ui/mobile-platform-icon";
import { MobileServerAccess } from "./MachineAccessSettings";
import { mobileAppDownloads } from "@bb/domain";
import { buttonVariants } from "@bb/shared-ui/button";
import { useQuery } from "@tanstack/react-query";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { sdk } from "@/lib/sdk";
import { getNativeShell } from "@/lib/native-shell";
import { getUiLocale, uiLocaleTag } from "@/lib/ui-i18n";

export function MobileAppSection() {
  const releases = useQuery({
    queryKey: ["system", "mobile-app-releases"],
    queryFn: () => sdk.system.mobileAppReleases(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const android = releases.data?.android;
  const handshake = getNativeShell()?.handshake;
  const installedAndroid = handshake?.platform === "android" ? handshake : null;
  return (
    <section aria-label="Mobile app downloads" className="space-y-5">
      <div>
        <h2 className="text-base font-semibold">Mobile apps</h2>
        <p className="mt-1 text-sm text-subtle-foreground">
          Use bb from your phone
        </p>
      </div>
      <div className="space-y-5">
        <SettingsSection
          title={
            <span className="flex items-center gap-2">
              <MobilePlatformIcon platform="ios" />
              iOS
            </span>
          }
          description="Available through TestFlight"
          bodyClassName="space-y-4"
        >
          <p className="text-sm text-subtle-foreground">
            {getUiLocale() === "ja" ? (
              <>
                <a
                  href="https://apps.apple.com/app/testflight/id899247664"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  TestFlight
                </a>
                をインストールし、bbベータに参加してiPhoneにアプリをインストールしてください。
              </>
            ) : (
              <>
                Install{" "}
                <a
                  href="https://apps.apple.com/app/testflight/id899247664"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  TestFlight
                </a>
                , then join the bb beta to install the app on your iPhone.
              </>
            )}
          </p>
          <a
            href={mobileAppDownloads.ios}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants()}
          >
            Join iOS TestFlight
          </a>
        </SettingsSection>
        <SettingsSection
          title={
            <span className="flex items-center gap-2">
              <MobilePlatformIcon platform="android" />
              Android
            </span>
          }
          description="Direct download for Android phones"
          bodyClassName="space-y-4"
        >
          <p className="text-sm text-subtle-foreground">
            Download the APK and open it on your phone to install. Allow
            installation from your browser if prompted.
          </p>
          <p className="text-sm text-subtle-foreground">
            Google Play access is under review. For now, return here for
            updates.
          </p>
          {installedAndroid && (
            <div className="space-y-1 text-sm">
              <p>
                {getUiLocale() === "ja" ? "インストール済み：" : "Installed: "}
                {installedAndroid.appVersion}
                {installedAndroid.androidVersionCode !== undefined &&
                  (getUiLocale() === "ja"
                    ? `（ビルド ${installedAndroid.androidVersionCode}）`
                    : ` (build ${installedAndroid.androidVersionCode})`)}
              </p>
              <p role="status">
                {(() => {
                  const ja = getUiLocale() === "ja";
                  if (installedAndroid.androidVersionCode === undefined) {
                    return ja
                      ? "このアプリはビルド番号を報告しません。最新のAPKをダウンロードして更新を確認してください。"
                      : "This app does not report its build number. Download the latest APK to check for updates.";
                  }
                  if (releases.isPending) {
                    return ja ? "更新を確認中…" : "Checking for updates…";
                  }
                  if (!android) {
                    return ja
                      ? "更新を確認できません。最新のAPKは引き続きダウンロードできます。"
                      : "Unable to check for updates. You can still download the latest APK.";
                  }
                  if (
                    installedAndroid.androidVersionCode < android.versionCode
                  ) {
                    return ja ? "更新があります" : "Update available";
                  }
                  if (
                    installedAndroid.androidVersionCode === android.versionCode
                  ) {
                    return ja ? "最新の状態です" : "You’re up to date";
                  }
                  return ja
                    ? "公開済みの最新リリースより新しいビルドを実行しています"
                    : "You’re running a newer build than the latest published release";
                })()}
              </p>
            </div>
          )}
          {android ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-subtle-foreground">Version</dt>
              <dd>
                {android.version}
                {getUiLocale() === "ja" ? "（ビルド " : " (build "}
                {android.versionCode}
                {getUiLocale() === "ja" ? "）" : ")"}
              </dd>
              <dt className="text-subtle-foreground">Updated</dt>
              <dd>
                <time dateTime={android.updatedAt}>
                  {new Date(android.updatedAt).toLocaleDateString(
                    uiLocaleTag(),
                    {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    },
                  )}
                </time>
              </dd>
              <dt className="text-subtle-foreground">Download size</dt>
              <dd>{Math.ceil(android.size / 1024 / 1024)} MB</dd>
            </dl>
          ) : (
            <p className="text-sm text-subtle-foreground" role="status">
              {releases.isPending
                ? "Checking the latest release…"
                : "Release details are unavailable. You can still download the APK."}
            </p>
          )}
          <a
            href={mobileAppDownloads.android}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants()}
          >
            Download Android APK
          </a>
        </SettingsSection>
      </div>
      <MobileServerAccess
        renderPluginSettings={(pluginId) => (
          <PluginMobileSettingsSections pluginId={pluginId} />
        )}
      />
    </section>
  );
}
