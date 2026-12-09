import type { RunningTestServer } from "./test-app.js";

export async function signedInAppCookie(
  server: RunningTestServer,
): Promise<string> {
  const response = await fetch(
    `${server.baseUrl}/api/v1/access/local-sessions`,
    {
      method: "POST",
      headers: {
        authorization: server.localAuthorization,
        "content-type": "application/json",
      },
      body: JSON.stringify({ label: "bb desktop (test)" }),
    },
  );
  if (!response.ok) {
    throw new Error(`local session failed with HTTP ${response.status}`);
  }
  const session = (await response.json()) as {
    token: string;
    cookieName: string;
  };
  return `${session.cookieName}=${session.token}`;
}
