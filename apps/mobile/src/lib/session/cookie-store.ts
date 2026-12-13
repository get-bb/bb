import type { DesktopSession } from "@bb/connect-client";
import type { DeviceBrowserSession } from "../device-auth";

export interface SessionCookieSpec {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: string;
}

export interface CookieStoreLike {
  set(
    url: string,
    cookie: SessionCookieSpec,
    useWebKit: boolean,
  ): Promise<unknown>;
}

function cookieDomainMatches(domain: string, host: string): boolean {
  const bare = domain.replace(/^\./u, "").toLowerCase();
  return host === bare || host.endsWith(`.${bare}`);
}

export function sessionCookieSpec(
  session: DesktopSession,
  serverUrl: string,
): SessionCookieSpec {
  const { cookie } = session;
  const url = new URL(serverUrl);
  if (!cookieDomainMatches(cookie.domain, url.hostname)) {
    throw new Error(
      `Desktop-session cookie domain ${cookie.domain} does not match ${url.hostname}`,
    );
  }
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: "/",
    secure: url.protocol === "https:",
    httpOnly: true,
    expires: cookieExpiry(cookie.expiresAt),
  };
}

function cookieExpiry(at: number): string {
  return new Date(at).toISOString().replace(/Z$/u, "+00:00");
}

export function deviceBrowserCookieSpec(
  session: DeviceBrowserSession,
  serverUrl: string,
): SessionCookieSpec {
  const url = new URL(serverUrl);
  return {
    name: session.cookieName,
    value: session.token,
    domain: url.hostname,
    path: "/",
    secure: url.protocol === "https:",
    httpOnly: true,
    expires: cookieExpiry(session.expiresAt),
  };
}

export async function installSessionCookie(
  cookieStore: CookieStoreLike,
  serverUrl: string,
  session: DesktopSession,
): Promise<void> {
  const spec = sessionCookieSpec(session, serverUrl);
  await cookieStore.set(serverUrl, spec, false);
  await cookieStore.set(serverUrl, spec, true);
}

const EXPIRED_COOKIE_DATE = cookieExpiry(Date.UTC(2000, 0, 1));

export function createDeviceBrowserCookieWriter(store: CookieStoreLike) {
  const pendingByCookie = new Map<string, Promise<void>>();
  function enqueue(spec: SessionCookieSpec, write: () => Promise<void>) {
    const key = `${spec.domain}\0${spec.name}`;
    const previous = pendingByCookie.get(key) ?? Promise.resolve();
    const next = previous.then(write, write);
    pendingByCookie.set(key, next);
    const done = () => {
      if (pendingByCookie.get(key) === next) pendingByCookie.delete(key);
    };
    void next.then(done, done);
    return next;
  }

  return function open(serverUrl: string) {
    let retired = false;
    const expirations = new Map<string, SessionCookieSpec>();
    return {
      get retired() {
        return retired;
      },
      install(session: DeviceBrowserSession): Promise<void> {
        if (retired) return Promise.resolve();
        const spec = deviceBrowserCookieSpec(session, serverUrl);
        return enqueue(spec, async () => {
          if (retired) return;
          expirations.set(spec.name, {
            ...spec,
            value: "",
            expires: EXPIRED_COOKIE_DATE,
          });
          for (const webKit of [false, true]) {
            if (retired) return;
            if ((await store.set(serverUrl, spec, webKit)) === false) {
              throw new Error("Could not install this phone’s browser cookie");
            }
          }
        });
      },
      retire(): void {
        if (retired) return;
        retired = true;
        for (const expired of expirations.values()) {
          void enqueue(expired, async () => {
            await Promise.allSettled(
              [false, true].map(async (webKit) =>
                store.set(serverUrl, expired, webKit),
              ),
            );
          });
        }
      },
    };
  };
}
