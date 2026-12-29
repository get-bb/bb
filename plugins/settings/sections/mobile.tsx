import { useQuery } from "@tanstack/react-query";
import { mobileAppDownloads } from "@bb/domain";
import type { ServerAccessStatus } from "@bb/server-contract";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { buttonVariants } from "@bb/shared-ui/button";
import { MobilePlatformIcon } from "@bb/shared-ui/mobile-platform-icon";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { Navigate, System } from "@get-bb/plugin";
import { Outlet, useService } from "@get-bb/plugin/app";
import { UrlLink } from "@get-bb/plugin/ui";
import { SettingsView } from "../contract";
import { useSystemConfig } from "../shared/config";
import { CopyButton } from "../shared/copy-button";
import { withQueries } from "../shared/queries";

type ServerAccessProvider = ServerAccessStatus["providers"][number];

function isInMobileApp(): boolean {
  const bb: unknown = Reflect.get(window, "bb");
  return typeof bb === "object" && bb !== null && "native" in bb;
}

function arrangeRoutes(
  providers: readonly ServerAccessProvider[],
  order: readonly string[],
): ServerAccessProvider[] {
  const rank = ({ id }: ServerAccessProvider) =>
    order.includes(id) ? order.indexOf(id) : order.length;
  return [...providers].sort((left, right) => rank(left) - rank(right));
}

function RouteAddresses({ urls }: { urls: readonly string[] }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-x-3 text-xs text-subtle-foreground">
      {urls.map((url) => (
        <span key={url} className="flex min-w-0 items-center gap-1">
          <span className="truncate">{url}</span>
          <CopyButton
            text={url}
            label={`Copy ${url}`}
            successMessage="Address copied"
            className="shrink-0"
          />
        </span>
      ))}
    </div>
  );
}

function MachineAccessLoading() {
  return (
    <p
      role="status"
      className="flex h-8 items-center gap-2 text-xs text-subtle-foreground"
    >
      <ActivityMotion motion="spin" icon="Spinner" iconClassName="size-3.5" />
      Loading connection settings…
    </p>
  );
}

function ServerAccess() {
  const navigate = useService(Navigate);
  const config = useSystemConfig();
  const access = config?.serverAccess;
  const machinesHref = navigate.settingsHref({ section: "machines" });
  const title = "Connect your phone";
  const routes = arrangeRoutes(
    access?.providers ?? [],
    config?.generalSettings.serverAccessOrder ?? [],
  );
  const readyRoutes = routes.filter(
    ({ availability }) => availability.status === "available",
  );
  return (
    <section aria-label={title} className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="mt-1 text-xs text-subtle-foreground">
          Your phone reaches bb over the same routes as your machines.{" "}
          <UrlLink
            className="underline underline-offset-2 hover:text-foreground"
            href={machinesHref}
          >
            Change routes
          </UrlLink>
        </p>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="px-4 py-3">
          {access === undefined ? (
            <MachineAccessLoading />
          ) : readyRoutes.length === 0 ? (
            <p className="text-sm text-subtle-foreground">
              No route is ready yet. Set one up in{" "}
              <UrlLink
                className="underline underline-offset-2 hover:text-foreground"
                href={machinesHref}
              >
                Settings → Machines
              </UrlLink>
              .
            </p>
          ) : (
            <ul
              aria-label="Ready routes"
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2"
            >
              {readyRoutes.map((provider) => (
                <li
                  key={provider.id}
                  aria-label={provider.displayName}
                  className="col-span-2 grid grid-cols-subgrid items-baseline text-sm"
                >
                  <span className="shrink-0 text-foreground">
                    {provider.displayName}
                  </span>
                  {provider.urls.length > 0 ? (
                    <RouteAddresses urls={provider.urls} />
                  ) : (
                    <span className="min-w-0 break-words text-xs text-subtle-foreground [overflow-wrap:anywhere]">
                      {provider.description}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {routes.map((provider) =>
            provider.pluginId === null ? null : (
              <Outlet
                key={provider.id}
                of={SettingsView}
                slot="pluginPage"
                props={{ page: "mobile", pluginId: provider.pluginId }}
              />
            ),
          )}
        </div>
      </div>
    </section>
  );
}

function MobileSettings() {
  const system = useService(System);
  const releases = useQuery({
    queryKey: ["mobile-releases"],
    queryFn: () => system.mobile.releases(),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const android = releases.data?.android;
  return (
    <>
      <div className="space-y-8" aria-label="Mobile app downloads" role="group">
        <SettingsSection
          title={
            <span className="flex items-center gap-2">
              <MobilePlatformIcon platform="ios" />
              iOS
            </span>
          }
          description="Available through TestFlight."
          bodyClassName="space-y-4"
        >
          <p className="text-sm text-subtle-foreground">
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
          </p>
          <a
            href={mobileAppDownloads.ios}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "outline", size: "sm" })}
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
          description="Direct download for Android phones."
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
          {android ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-subtle-foreground">Version</dt>
              <dd>
                {android.version} (build {android.versionCode})
              </dd>
              <dt className="text-subtle-foreground">Updated</dt>
              <dd>
                <time dateTime={android.updatedAt}>
                  {new Date(android.updatedAt).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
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
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Download Android APK
          </a>
        </SettingsSection>
      </div>
      {isInMobileApp() ? null : <ServerAccess />}
    </>
  );
}

export default withQueries(MobileSettings);
