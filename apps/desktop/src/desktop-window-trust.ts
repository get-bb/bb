export const BB_DESKTOP_GET_WINDOW_SERVER_URL_CHANNEL =
  "bb-desktop:get-window-server-url";

const SERVER_MOVE_ARRIVAL_PARAM = "bbServerMove";

function parseWebUrl(value: string | null): URL | null {
  if (value === null) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

interface IsBbServerPageArgs {
  pageUrl: string;
  serverUrl: string | null;
}

export function isBbServerPage(args: IsBbServerPageArgs): boolean {
  const page = parseWebUrl(args.pageUrl);
  const server = parseWebUrl(args.serverUrl);
  if (page === null || server === null) return false;
  if (page.origin === server.origin) return true;
  return (
    page.protocol === "https:" &&
    server.protocol === "http:" &&
    page.port === "" &&
    server.port === "" &&
    page.hostname === server.hostname
  );
}

interface LeavesBbServerArgs {
  connectAccountUrl: string | null;
  currentUrl: string;
  serverUrl: string | null;
  targetUrl: string;
}

export function leavesBbServer(args: LeavesBbServerArgs): boolean {
  const { serverUrl, targetUrl } = args;
  if (!isBbServerPage({ pageUrl: args.currentUrl, serverUrl })) return false;
  if (isBbServerPage({ pageUrl: targetUrl, serverUrl })) return false;
  const target = parseWebUrl(targetUrl);
  if (target === null) return true;
  const account = parseWebUrl(args.connectAccountUrl);
  const isConnectSignIn =
    account !== null &&
    target.origin === account.origin &&
    parseWebUrl(serverUrl)?.hostname.endsWith(`.${account.hostname}`) === true;
  return (
    !isConnectSignIn && !target.searchParams.has(SERVER_MOVE_ARRIVAL_PARAM)
  );
}
