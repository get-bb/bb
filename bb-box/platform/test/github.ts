/**
 * A stand-in for GitHub, for the tests of signing in with it: its authorize page, the code's
 * exchange for a token, and the user and their emails, as GitHub answers them, on a port of its
 * own. The platform reaches it through the test-only entry point (fixtures/github.ts), under the
 * path it would have on GitHub: `/github.com/login/oauth/access_token`, `/api.github.com/user`.
 *
 * Who is signed in to it is set with `as(login)`. A code works once, only with the OAuth app's
 * id and secret, the redirect address it was given for and the verifier of its challenge (PKCE),
 * as on GitHub.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

export interface GitHubUser {
  readonly id: number;
  readonly login: string;
  readonly name?: string | null;
  readonly emails: ReadonlyArray<{
    readonly email: string;
    readonly primary: boolean;
    readonly verified: boolean;
  }>;
}

export interface StandIn {
  readonly url: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Adds a GitHub account, or changes one (by id). */
  readonly add: (user: GitHubUser) => void;
  /** Who is signed in to GitHub in the browser that comes next. */
  readonly as: (login: string) => void;
  /**
   * What GitHub's authorize page does when its button is pressed, for a test without a browser:
   * the address it sends the browser back to, with a code and the state (or `error`).
   */
  readonly approve: (authorizeUrl: string, deny?: boolean) => string;
  /** The access tokens it has handed out, and how many codes it was asked to exchange. */
  readonly exchanged: () => number;
  readonly close: () => Promise<void>;
}

export const standInGitHub = async (): Promise<StandIn> => {
  const clientId = `Iv1.${randomBytes(8).toString("hex")}`;
  const clientSecret = randomBytes(20).toString("hex");
  const users = new Map<string, GitHubUser>();
  let current: string | undefined;
  const codes = new Map<
    string,
    { login: string; redirectUri: string; challenge: string | null }
  >();
  const tokens = new Map<string, string>();
  let exchanges = 0;

  /** The authorize request's own answer: where it sends the browser back to. */
  const decide = (address: URL, deny: boolean) => {
    const query = address.searchParams;
    if (query.get("client_id") !== clientId)
      throw new Error(`Unknown client_id ${query.get("client_id")}`);
    const redirectUri = query.get("redirect_uri") ?? "";
    const back = new URL(redirectUri);
    const state = query.get("state");
    if (state !== null) back.searchParams.set("state", state);
    if (deny) {
      back.searchParams.set("error", "access_denied");
      return back.href;
    }
    if (current === undefined)
      throw new Error("Nobody is signed in to GitHub.");
    const code = randomBytes(10).toString("hex");
    codes.set(code, {
      login: current,
      redirectUri,
      challenge: query.get("code_challenge"),
    });
    back.searchParams.set("code", code);
    return back.href;
  };

  const page = (address: URL) => {
    const user = current === undefined ? undefined : users.get(current);
    const approve = new URL(address);
    approve.pathname = "/github.com/login/oauth/authorize/approve";
    const deny = new URL(approve);
    deny.searchParams.set("deny", "1");
    return `<!doctype html><title>Authorize application</title>
<main style="font: 16px system-ui; max-width: 28rem; margin: 4rem auto">
<h1>Authorize bb box</h1>
<p>Signed in to the GitHub stand-in as <b>@${user?.login ?? "nobody"}</b>.</p>
<p><a href="${(approve.pathname + approve.search).replaceAll("&", "&amp;")}">Authorize</a>
<a href="${(deny.pathname + deny.search).replaceAll("&", "&amp;")}">Cancel</a></p>
</main>`;
  };

  const server: Server = createServer((request, response) => {
    const address = new URL(request.url ?? "/", "http://stand-in");
    const send = (status: number, body: unknown, type = "application/json") => {
      response.writeHead(status, { "content-type": type });
      response.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const bearer = () => {
      const login = tokens.get(
        (request.headers.authorization ?? "").replace(/^Bearer /i, ""),
      );
      return login === undefined ? undefined : users.get(login);
    };
    if (
      request.method === "GET" &&
      address.pathname === "/github.com/login/oauth/authorize"
    ) {
      return send(200, page(address), "text/html");
    }
    if (
      request.method === "GET" &&
      address.pathname === "/github.com/login/oauth/authorize/approve"
    ) {
      try {
        const to = decide(address, address.searchParams.get("deny") === "1");
        response.writeHead(302, { location: to });
        return response.end();
      } catch (error) {
        return send(400, (error as Error).message, "text/plain");
      }
    }
    if (
      request.method === "POST" &&
      address.pathname === "/github.com/login/oauth/access_token"
    ) {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        exchanges++;
        const form = new URLSearchParams(text);
        // The app's id and secret come in the body or as Basic authentication.
        const basic = /^Basic (.+)$/i.exec(request.headers.authorization ?? "");
        const [id, secret] = basic
          ? Buffer.from(basic[1]!, "base64").toString().split(":")
          : [form.get("client_id"), form.get("client_secret")];
        const code = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (
          id !== clientId ||
          secret !== clientSecret ||
          code === undefined ||
          code.redirectUri !== form.get("redirect_uri") ||
          (code.challenge !== null &&
            createHash("sha256").update(verifier).digest("base64url") !==
              code.challenge)
        ) {
          return send(200, {
            error: "bad_verification_code",
            error_description: "The code passed is incorrect or expired.",
          });
        }
        const token = `gho_${randomBytes(16).toString("hex")}`;
        tokens.set(token, code.login);
        send(200, {
          access_token: token,
          token_type: "bearer",
          scope: "read:user,user:email",
        });
      });
      return;
    }
    if (
      request.method === "GET" &&
      address.pathname === "/api.github.com/user"
    ) {
      const user = bearer();
      if (user === undefined) return send(401, { message: "Bad credentials" });
      return send(200, {
        id: user.id,
        login: user.login,
        name: user.name ?? null,
        // GitHub shows the public email only if the person chose one; none here.
        email: null,
        avatar_url: `https://avatars.example/${user.id}`,
      });
    }
    if (
      request.method === "GET" &&
      address.pathname === "/api.github.com/user/emails"
    ) {
      const user = bearer();
      if (user === undefined) return send(401, { message: "Bad credentials" });
      return send(
        200,
        user.emails.map((entry) => ({ ...entry, visibility: null })),
      );
    }
    send(404, { message: "Not Found" });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as { port: number }).port;

  return {
    url: `http://127.0.0.1:${port}`,
    clientId,
    clientSecret,
    add: (user) => void users.set(user.login, user),
    as: (login) => {
      if (!users.has(login)) throw new Error(`No GitHub account ${login}.`);
      current = login;
    },
    approve: (authorizeUrl, deny = false) => {
      const address = new URL(authorizeUrl);
      if (
        address.origin !== "https://github.com" ||
        address.pathname !== "/login/oauth/authorize"
      )
        throw new Error(`Not GitHub's authorize page: ${authorizeUrl}`);
      return decide(address, deny);
    },
    exchanged: () => exchanges,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
