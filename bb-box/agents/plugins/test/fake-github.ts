import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

type Pull = {
  number: number;
  title: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  closed_at: string | null;
  updated_at: string;
  mergeable: boolean | null;
  html_url: string;
  user: { login: string };
  head: { ref: string; sha: string };
  base: { ref: string };
  requested_reviewers: unknown[];
  body?: string;
};

/**
 * A stand-in for GitHub's API and for the two calls of its device flow, with ETags: a request
 * that carries the ETag of what it would get is answered 304. Nothing here is GitHub itself.
 */
export async function fakeGithub() {
  const users = new Map<
    string,
    { login: string; id: number; name: string | null; email: string | null }
  >();
  const pulls = new Map<string, Pull>();
  const reviews = new Map<string, unknown[]>();
  const statuses = new Map<string, { state: string }[]>();
  const runs = new Map<
    string,
    { status: string; conclusion: string | null }[]
  >();
  const device = {
    code: "dev-code-1",
    user: "WDJB-MJHT",
    token: null as string | null,
    polls: 0,
  };
  const seen: {
    method: string;
    path: string;
    status: number;
    login: string | null;
  }[] = [];
  let url = "";

  const bodyOf = async (request: IncomingMessage) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    return text === "" ? {} : JSON.parse(text);
  };

  const server = createServer(async (request, response) => {
    const path = (request.url ?? "/").split("?")[0]!;
    const query = new URL(request.url ?? "/", "http://x").searchParams;
    const method = request.method ?? "GET";
    const token =
      /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    const user = users.get(token);
    const send = (
      status: number,
      json?: unknown,
      headers: Record<string, string> = {},
    ) => {
      seen.push({ method, path, status, login: user?.login ?? null });
      if (json === undefined) return response.writeHead(status, headers).end();
      const text = JSON.stringify(json);
      const etag = `"${createHash("sha1").update(text).digest("hex")}"`;
      if (method === "GET" && request.headers["if-none-match"] === etag) {
        seen[seen.length - 1]!.status = 304;
        return response.writeHead(304, { etag }).end();
      }
      response
        .writeHead(status, {
          "content-type": "application/json",
          etag,
          ...headers,
        })
        .end(text);
    };
    if (method === "POST" && path === "/login/device/code") {
      const body = await bodyOf(request);
      if (body.client_id !== "test-client")
        return send(400, { error: "bad client" });
      return send(200, {
        device_code: device.code,
        user_code: device.user,
        verification_uri: `${url}/login/device`,
        expires_in: 900,
        interval: 1,
      });
    }
    if (method === "POST" && path === "/login/oauth/access_token") {
      const body = await bodyOf(request);
      device.polls++;
      if (body.device_code !== device.code)
        return send(200, { error: "expired_token" });
      return send(
        200,
        device.token === null
          ? { error: "authorization_pending" }
          : { access_token: device.token },
      );
    }
    // A person's picture, which a browser asks for with no token.
    const avatar = /^\/avatars\/([^/]+)$/.exec(path);
    if (method === "GET" && avatar !== null) {
      seen.push({ method, path, status: 200, login: null });
      const letter = (avatar[1]![0] ?? "?")
        .toUpperCase()
        .replace(/[^A-Z0-9]/, "?");
      return response
        .writeHead(200, {
          "content-type": "image/svg+xml",
          "cache-control": "no-store",
        })
        .end(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0f766e"/><text x="32" y="43" font-family="sans-serif" font-size="32" fill="#fff" text-anchor="middle">${letter}</text></svg>`,
        );
    }
    if (user === undefined) return send(401, { message: "Bad credentials" });
    if (method === "GET" && path === "/user") {
      return send(
        200,
        { ...user, avatar_url: `${url}/avatars/${user.login}` },
        { "x-oauth-scopes": "repo, read:org" },
      );
    }
    // A search for pull requests, by author only, newest change first, as `/search/issues` answers.
    if (method === "GET" && path === "/search/issues") {
      const q = query.get("q") ?? "";
      const author = /author:(\S+)/.exec(q)?.[1];
      const mergedFrom = /merged:>=(\S+)/.exec(q)?.[1];
      const perPage = Number(query.get("per_page") ?? 30);
      const page = Number(query.get("page") ?? 1);
      const mine = [...pulls.entries()]
        .filter(([, pull]) => pull.user.login === author)
        .filter(
          ([, pull]) => !q.includes("is:merged") || pull.merged_at !== null,
        )
        .filter(
          ([, pull]) =>
            mergedFrom === undefined || (pull.merged_at ?? "") >= mergedFrom,
        )
        .sort(([, a], [, b]) => b.updated_at.localeCompare(a.updated_at));
      return send(200, {
        total_count: mine.length,
        items: mine
          .slice((page - 1) * perPage, page * perPage)
          .map(([key, pull]) => ({
            repository_url: `${url}/repos/${key.split("#")[0]}`,
            number: pull.number,
            title: pull.title,
            state: pull.state,
            draft: pull.draft,
            html_url: pull.html_url,
            updated_at: pull.updated_at,
            pull_request: {
              html_url: pull.html_url,
              merged_at: pull.merged_at,
            },
          })),
      });
    }
    const repo = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    if (repo === null) return send(404, { message: "Not Found" });
    const [, name, rest = ""] = repo;
    if (method === "GET" && rest === "")
      return send(200, { default_branch: "main" });
    if (method === "POST" && rest === "/pulls") {
      const body = await bodyOf(request);
      const open = [...pulls.entries()].find(
        ([key, pull]) =>
          key.startsWith(`${name}#`) &&
          pull.head.ref === body.head &&
          pull.state === "open",
      );
      if (open !== undefined) {
        return send(422, {
          message: "Validation Failed",
          errors: [
            { message: "A pull request already exists for this branch." },
          ],
        });
      }
      const number =
        [...pulls.keys()].filter((key) => key.startsWith(`${name}#`)).length +
        1;
      const pull: Pull = {
        number,
        title: body.title,
        state: "open",
        draft: body.draft === true,
        merged: false,
        merged_at: null,
        closed_at: null,
        updated_at: new Date().toISOString(),
        mergeable: true,
        html_url: `${url}/${name}/pull/${number}`,
        user: { login: user.login },
        head: { ref: body.head, sha: `sha-${number}` },
        base: { ref: body.base },
        requested_reviewers: [],
        ...(body.body === undefined ? {} : { body: body.body }),
      };
      pulls.set(`${name}#${number}`, pull);
      return send(201, pull);
    }
    if (method === "GET" && rest === "/pulls") {
      const head = (query.get("head") ?? "").split(":").at(-1);
      return send(
        200,
        [...pulls.entries()]
          .filter(
            ([key, pull]) =>
              key.startsWith(`${name}#`) && pull.head.ref === head,
          )
          .map(([, pull]) => pull),
      );
    }
    const one = /^\/pulls\/(\d+)(\/reviews)?$/.exec(rest);
    if (method === "GET" && one !== null) {
      const pull = pulls.get(`${name}#${one[1]}`);
      if (pull === undefined) return send(404, { message: "Not Found" });
      return send(
        200,
        one[2] === undefined ? pull : (reviews.get(`${name}#${one[1]}`) ?? []),
      );
    }
    const commit = /^\/commits\/([^/]+)\/(status|check-runs)$/.exec(rest);
    if (method === "GET" && commit !== null) {
      return commit[2] === "status"
        ? send(200, { statuses: statuses.get(commit[1]!) ?? [] })
        : send(200, { check_runs: runs.get(commit[1]!) ?? [] });
    }
    return send(404, { message: "Not Found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    host: new URL(url).host,
    seen,
    device,
    pulls,
    reviews,
    statuses,
    runs,
    /** A person at GitHub, and the token that is theirs. */
    user(
      token: string,
      login: string,
      id: number,
      more: { name?: string; email?: string } = {},
    ) {
      users.set(token, {
        login,
        id,
        name: more.name ?? null,
        email: more.email ?? null,
      });
    },
    /** Change a pull request the way GitHub would: its `updated_at` moves with it. */
    change(key: string, change: Partial<Pull>) {
      Object.assign(pulls.get(key)!, change, {
        updated_at: new Date().toISOString(),
      });
    },
    close: () =>
      new Promise<void>((resolve) => void server.close(() => resolve())),
  };
}
