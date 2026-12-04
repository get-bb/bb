/**
 * Push to publish (docs/installing-apps.md, step 2, piece 11; docs/protocol/2-calls.md, "An app's
 * git repository"): every app may have a git repository on the box, served over git's smart HTTP
 * protocol by the machine's own `git http-backend`, run by the platform for each request.
 *
 *   GET  <box>/git/<id>.git/info/refs?service=git-upload-pack | git-receive-pack
 *   POST <box>/git/<id>.git/git-upload-pack                      a clone or a fetch
 *   POST <box>/git/<id>.git/git-receive-pack                     a push
 *
 * The same door is at the raw route of `app.bb.box`, `/api/w/<ws>/raw/box/git/<id>.git/...`,
 * which is how discovery names it. Both take a token that acts as a person (tokens.ts), as
 * `Authorization: Bearer <token>` or as the password of HTTP basic authentication with any user
 * name, which is what git asks a person for; never a cookie or a frame's token. The token must
 * reach `app.bb.box` and its member hold `install`: only the owner pushes and clones, for now.
 *
 * A push that moves `main` is installed before it is accepted. The repositories carry no hooks
 * of their own: each request runs git with `core.hooksPath` set to the hooks the platform writes
 * at start (`<data>/git-hooks`: written, not shipped, so that a packed package's lost executable
 * bit cannot make git skip one). The pre-receive hook hands the pushed refs, and where git keeps
 * the pushed objects until the push is accepted, back to this process (`POST /bb/git/hook` on
 * the loopback address, with the push's own secret); the platform reads the commit's files with
 * `git archive` and installs them through the installer (installs.ts) as an upload of the same
 * files, as the pusher. The hook prints what the platform answers, which git shows as `remote:`
 * lines, and accepts the push only if that version went live. A version that is built
 * (builds.ts) says what its build prints as it prints it, so the pusher sees the build as it
 * runs; while it prints nothing, git itself sends a keepalive every few seconds
 * (`receive.keepAlive`), so that nothing between the pusher and the box takes the push for dead
 * during minutes of npm.
 *
 * Bodies are streamed both ways, with no limit of size; a push's body is cut off only when
 * nothing of it arrives for 30 seconds (live/front.ts). Two pushes to one repository take their
 * turn: the second begins once the first has ended, and sees `main` where the first left it.
 */
import { Context, Effect, Exit, Layer } from "effect";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { platformApp } from "./apps.ts";
import { Apps } from "./apps.ts";
import { boxApiName } from "./box/api.ts";
import { bearer, Callers, type MemberCaller } from "./callers.ts";
import { appIdProblem } from "./environment.ts";
import { Refused } from "./errors.ts";
import { privateDir } from "./files.ts";
import { Installs } from "./installs.ts";
import { FrontDoor } from "./live/front.ts";
import { remoteAddress } from "./remote.ts";
import {
  commitArchive,
  gitEnv,
  hasRefs,
  leastGit,
  mainTip,
  makeRepo,
  repoDir,
  reposDir,
  usableGit,
} from "./repos.ts";
import { Settings } from "./settings.ts";

export interface GitDoorShape {
  /**
   * Serves a request for an app's repository: `rest` is `/<id>.git/...`; `ws` is the workspace
   * in the path when it came by the raw route.
   */
  readonly serve: (
    request: IncomingMessage,
    response: ServerResponse,
    rest: string,
    ws: string | undefined,
    proceed: () => void,
  ) => void;
  /** `POST /bb/git/hook`: the pre-receive hook of a push in progress. */
  readonly hook: (request: IncomingMessage, response: ServerResponse) => void;
  /** The machine's git version the door uses, or undefined when there is none it can use. */
  readonly version: string | undefined;
}

/** The hook's own routes path. */
export const hookPath = "/bb/git/hook";

const zero = /^0+$/;
const appIdPattern = /^[a-z0-9-]+$/;

/** The pre-receive hook, run by git for a push, with the platform's Node. */
const preReceive = `#!/bin/sh
# bb box: a push that moves main is installed before it is accepted (platform/src/git.ts).
exec "$BB_BOX_NODE" "$BB_BOX_GIT_HOOK_SCRIPT"
`;

/**
 * What the pre-receive hook runs: it hands the pushed refs, and where git keeps the pushed objects
 * until the push is accepted, to the platform, prints what it answers (git shows it as "remote:"
 * lines), and accepts the push only if the platform says so. Plain JavaScript, no dependency.
 */
const hookScript = `// bb box's pre-receive hook, written by the platform at start (platform/src/git.ts).
import { request } from "node:http";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const refs = input
  .split("\\n")
  .filter((line) => line !== "")
  .map((line) => {
    const [old, now, ref] = line.split(" ");
    return { old, new: now, ref };
  });
const objects = {};
for (const name of [
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_QUARANTINE_PATH",
]) {
  if (process.env[name]) objects[name] = process.env[name];
}
const body = JSON.stringify({ push: process.env.BB_BOX_GIT_PUSH, refs, objects });
let accepted = false;
const asked = request(
  process.env.BB_BOX_GIT_HOOK_URL,
  {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
  },
  (answer) => {
    let rest = "";
    answer.setEncoding("utf8");
    const line = (text) => {
      if (text === "") return;
      let said;
      try {
        said = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof said.say === "string") process.stderr.write(said.say + "\\n");
      if (said.accept === true) accepted = true;
    };
    answer.on("data", (text) => {
      rest += text;
      for (let at = rest.indexOf("\\n"); at !== -1; at = rest.indexOf("\\n")) {
        line(rest.slice(0, at));
        rest = rest.slice(at + 1);
      }
    });
    answer.on("end", () => {
      line(rest);
      process.exit(accepted ? 0 : 1);
    });
    answer.on("error", () => process.exit(1));
  },
);
asked.on("error", (error) => {
  process.stderr.write("bb box could not be reached: " + error.message + "\\n");
  process.exit(1);
});
asked.end(body);
`;

/** A push the door has under way: who pushes to which repository. */
interface Push {
  readonly id: string;
  readonly repo: string;
  readonly caller: MemberCaller;
  /** Called off when the pusher goes away. */
  readonly stop: AbortController;
  /** Ends the repository's turn, once its hook has taken it. */
  release: () => void;
}

/** The token in `Authorization`: a bearer token, or the password of basic authentication. */
const tokenOf = (header: string | undefined) => {
  const asBearer = bearer(header);
  if (asBearer !== undefined) return asBearer;
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header ?? "");
  if (basic === null) return undefined;
  const pair = Buffer.from(basic[1]!, "base64").toString("utf8");
  const colon = pair.indexOf(":");
  // Any user name; the token is the password (or the name, given alone).
  const token =
    colon === -1 ? pair : pair.slice(colon + 1) || pair.slice(0, colon);
  return token === "" ? undefined : token;
};

const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * A refusal in a form git prints: plain text, which git shows as `remote:` lines before it says
 * what failed.
 */
const say = (
  response: ServerResponse,
  status: number,
  sentence: string,
  headers: Record<string, string> = {},
) => {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const body = `${sentence}\n`;
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-cache",
    ...headers,
  });
  response.end(body);
};

/** Reads a small JSON body, or answers undefined. */
const smallBody = (request: IncomingMessage, limit: number) =>
  new Promise<unknown>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > limit) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(undefined);
      }
    });
    request.on("error", () => resolve(undefined));
  });

export class GitDoor extends Context.Service<GitDoor, GitDoorShape>()(
  "bb-box/GitDoor",
) {
  static readonly layer = Layer.effect(
    GitDoor,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const callers = yield* Callers;
      const installs = yield* Installs;
      const apps = yield* Apps;
      const front = yield* FrontDoor;
      const dataDir = settings.dataDir;
      const version = usableGit();
      const hooksDir = join(dataDir, "git-hooks");
      const hookFile = join(hooksDir, "hook.mjs");
      const hookUrl = `http://127.0.0.1:${settings.port}${hookPath}`;

      if (version !== undefined) {
        privateDir(reposDir(dataDir));
        privateDir(hooksDir);
        writeFileSync(join(hooksDir, "pre-receive"), preReceive, {
          mode: 0o755,
        });
        chmodSync(join(hooksDir, "pre-receive"), 0o755);
        writeFileSync(hookFile, hookScript, { mode: 0o644 });
      } else {
        yield* Effect.logWarning(
          `The machine has no git ${leastGit} or later with git http-backend: apps cannot be pushed to this bb box.`,
        );
      }

      /** Pushes under way, by their secret. */
      const pushes = new Map<string, Push>();
      /** The push each repository is taking, in turn: the promise ends when it has. */
      const turns = new Map<string, Promise<void>>();
      /** Waits for the repository's turn; the function it gives ends it. */
      const takeTurn = (id: string) => {
        const before = turns.get(id) ?? Promise.resolve();
        let end!: () => void;
        const mine = new Promise<void>((resolve) => (end = resolve));
        const chained = before.then(() => mine);
        turns.set(id, chained);
        void chained.then(() => {
          if (turns.get(id) === chained) turns.delete(id);
        });
        return before.then(() => end);
      };

      // ---- The door ---------------------------------------------------------------------

      const serve = (
        request: IncomingMessage,
        response: ServerResponse,
        rest: string,
        ws: string | undefined,
        proceed: () => void,
      ) => {
        const refuse = (
          status: number,
          sentence: string,
          headers?: Record<string, string>,
        ) => {
          request.resume();
          say(response, status, sentence, headers);
        };
        if (version === undefined) {
          return refuse(
            503,
            `This bb box cannot serve git: the machine it runs on has no git ${leastGit} or later with git http-backend. Send the packed folder to the raw route /install of app.bb.box instead.`,
          );
        }
        const query = new URLSearchParams(
          (request.url ?? "").split("?").slice(1).join("?"),
        );
        const part =
          /^\/([^/]+)\.git(\/info\/refs|\/git-upload-pack|\/git-receive-pack)$/.exec(
            rest,
          );
        const service =
          part?.[2] === "/info/refs"
            ? query.get("service")
            : part?.[2]?.slice(1);
        const method = request.method ?? "GET";
        if (
          part === null ||
          (service !== "git-upload-pack" && service !== "git-receive-pack") ||
          (part[2] === "/info/refs"
            ? method !== "GET" && method !== "HEAD"
            : method !== "POST")
        ) {
          return refuse(
            404,
            `This is git's smart HTTP protocol, nothing else: an app's repository is ${settings.publicUrl}/git/<app id>.git, for git clone and git push.`,
          );
        }
        const id = part[1]!;

        // Who: a token that acts as a person, the owner, as for app.bb.box's own install.
        const challenge = {
          "www-authenticate": 'Basic realm="bb box", charset="UTF-8"',
        };
        const token = tokenOf(one(request.headers.authorization));
        if (token === undefined) {
          return refuse(
            401,
            "Give a token that acts as you: as the password (any user name), or as Authorization: Bearer <token>.",
            challenge,
          );
        }
        const caller = callers.fromToken(token);
        if (caller instanceof Refused) {
          return refuse(caller.status, caller.message, challenge);
        }
        if (caller.via === "browser") {
          return refuse(
            403,
            "A frame's token does not reach git: use a token that acts as a person.",
          );
        }
        if (ws !== undefined) {
          const wrong = callers.workspace(ws);
          if (wrong !== undefined) return refuse(wrong.status, wrong.message);
        }
        const door = platformApp.api!.raw.find(
          (route) => route.prefix === "/git",
        )!;
        const allowed = callers.mayUse(
          caller,
          platformApp,
          door,
          `${boxApiName} raw /git`,
        );
        if (allowed instanceof Refused)
          return refuse(allowed.status, allowed.message);

        // Which repository.
        if (!appIdPattern.test(id) || appIdProblem(id) !== undefined) {
          return refuse(
            404,
            `"${id}" is not an id an app may have, so it has no repository: lowercase letters, digits and "-", not box.`,
          );
        }
        const repo = repoDir(dataDir, id);
        const pushing = service === "git-receive-pack";
        if (!pushing && (!existsSync(repo) || !hasRefs(dataDir, repo))) {
          const app = apps.byId(id);
          return refuse(
            404,
            app === undefined
              ? `There is no app ${id} here, and no repository of it. Push to this address to install it.`
              : `${app.name} has no repository here: it was uploaded or came with bb box, and nothing was pushed to it. A push to this address installs what it pushes in its place.`,
          );
        }

        const run = (push: { secret: string } | undefined, end: () => void) => {
          if (pushing && !existsSync(repo)) makeRepo(dataDir, id);
          const hookEnv: Record<string, string> =
            push === undefined
              ? {}
              : {
                  BB_BOX_NODE: process.execPath,
                  BB_BOX_GIT_HOOK_SCRIPT: hookFile,
                  BB_BOX_GIT_HOOK_URL: hookUrl,
                  BB_BOX_GIT_PUSH: push.secret,
                };
          const headers = request.headers;
          const env = gitEnv(dataDir, {
            GIT_PROJECT_ROOT: reposDir(dataDir),
            GIT_HTTP_EXPORT_ALL: "1",
            PATH_INFO: `/${id}.git${part[2]}`,
            REQUEST_METHOD: method,
            QUERY_STRING: (request.url ?? "").split("?").slice(1).join("?"),
            CONTENT_TYPE: one(headers["content-type"]) ?? "",
            REMOTE_USER: caller.member.email,
            REMOTE_ADDR: remoteAddress(
              request.socket.remoteAddress,
              one(headers["x-forwarded-for"]),
              settings.trustProxy,
            ),
            ...(headers["content-length"] === undefined
              ? {}
              : { CONTENT_LENGTH: one(headers["content-length"])! }),
            ...(headers["content-encoding"] === undefined
              ? {}
              : { HTTP_CONTENT_ENCODING: one(headers["content-encoding"])! }),
            ...(headers["git-protocol"] === undefined
              ? {}
              : { GIT_PROTOCOL: one(headers["git-protocol"])! }),
            ...hookEnv,
          });
          const child = spawn(
            "git",
            [
              "-c",
              `core.hooksPath=${hooksDir}`,
              "-c",
              "http.receivepack=true",
              "-c",
              "http.uploadpack=true",
              // While the hook prints nothing (a build in a quiet minute), git sends a keepalive
              // this often, so that no proxy and no client gives up on a silent connection.
              "-c",
              "receive.keepAlive=5",
              "http-backend",
            ],
            { env, stdio: ["pipe", "pipe", "pipe"] },
          );
          let ended = false;
          const finish = () => {
            if (ended) return;
            ended = true;
            end();
          };
          child.on("error", () => {
            finish();
            say(response, 500, "git http-backend could not be started.");
          });
          child.stdin.on("error", () => undefined);
          child.stderr.setEncoding("utf8");
          child.stderr.on("data", (text: string) =>
            process.stderr.write(`[git ${id}] ${text}`),
          );
          response.on("close", () => {
            if (!response.writableFinished && child.exitCode === null)
              child.kill();
          });
          proceed();
          request.pipe(child.stdin);

          // What git http-backend writes is CGI: headers, a blank line, then the body, which is
          // passed on as it comes.
          let head = Buffer.alloc(0);
          let headed = false;
          child.stdout.on("data", (chunk: Buffer) => {
            if (headed) {
              if (!response.write(chunk)) {
                child.stdout.pause();
                response.once("drain", () => child.stdout.resume());
              }
              return;
            }
            head = Buffer.concat([head, chunk]);
            const crlf = head.indexOf("\r\n\r\n");
            const lf = head.indexOf("\n\n");
            const at = crlf !== -1 && (lf === -1 || crlf < lf) ? crlf : lf;
            if (at === -1) return;
            const gap = at === crlf ? 4 : 2;
            let status = 200;
            const answer: Record<string, string> = {};
            for (const line of head
              .subarray(0, at)
              .toString("utf8")
              .split(/\r?\n/)) {
              const colon = line.indexOf(":");
              if (colon <= 0) continue;
              const name = line.slice(0, colon).trim().toLowerCase();
              const value = line.slice(colon + 1).trim();
              if (name === "status") status = Number.parseInt(value, 10) || 200;
              else answer[name] = value;
            }
            response.writeHead(status, answer);
            headed = true;
            const body = head.subarray(at + gap);
            if (body.length > 0) response.write(body);
          });
          child.on("close", (code) => {
            finish();
            if (!headed)
              say(
                response,
                500,
                `git http-backend ended without an answer (${code}).`,
              );
            else response.end();
          });
        };

        if (!pushing || method !== "POST")
          return run(undefined, () => undefined);

        // A push: its objects are received at once, as they arrive; its hook waits for the
        // repository's turn, which ends when git has moved the refs (or not) and ended.
        const stop = new AbortController();
        response.on("close", () => {
          if (!response.writableFinished) stop.abort();
        });
        const secret = randomBytes(24).toString("base64url");
        const push: Push = { id, repo, caller, stop, release: () => undefined };
        pushes.set(secret, push);
        run({ secret }, () => {
          pushes.delete(secret);
          push.release();
        });
      };

      // ---- The hook ---------------------------------------------------------------------

      const hook = (request: IncomingMessage, response: ServerResponse) => {
        if (
          request.method !== "POST" ||
          request.headers.host !== `127.0.0.1:${settings.port}` ||
          request.headers["x-forwarded-for"] !== undefined ||
          request.headers["forwarded"] !== undefined
        ) {
          request.resume();
          return say(response, 403, "Only git's hook, run by this bb box.");
        }
        void smallBody(request, 4 * 1024 * 1024).then(async (body) => {
          const given = body as
            | {
                push?: unknown;
                refs?: unknown;
                objects?: unknown;
              }
            | undefined;
          const push =
            typeof given?.push === "string"
              ? pushes.get(given.push)
              : undefined;
          if (push === undefined || !Array.isArray(given?.refs)) {
            return say(
              response,
              403,
              "There is no push under way with that secret.",
            );
          }
          response.writeHead(200, {
            "content-type": "application/x-ndjson",
            "cache-control": "no-cache",
          });
          const line = (said: Record<string, unknown>) =>
            response.write(`${JSON.stringify(said)}\n`);
          const tell = (text: string) => {
            for (const piece of text.split("\n")) line({ say: piece });
          };
          const objects: Record<string, string> = {};
          if (typeof given.objects === "object" && given.objects !== null) {
            for (const [name, value] of Object.entries(given.objects)) {
              if (
                typeof value === "string" &&
                /^GIT_(OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH)$/.test(
                  name,
                )
              )
                objects[name] = value;
            }
          }
          const refs = (given.refs as Array<Record<string, unknown>>).flatMap(
            (ref) =>
              typeof ref?.["ref"] === "string" &&
              typeof ref["old"] === "string" &&
              typeof ref["new"] === "string"
                ? [
                    {
                      ref: ref["ref"],
                      old: ref["old"],
                      new: ref["new"],
                    },
                  ]
                : [],
          );
          // One push of a repository at a time, from here until git has moved its refs.
          if (turns.has(push.id))
            tell(
              "Another push to this repository is under way: this one waits its turn.",
            );
          const end = await takeTurn(push.id);
          if (!pushes.has(given.push as string)) {
            // The push ended while it waited.
            end();
            return response.end();
          }
          push.release = end;
          const accepted = await decide(push, refs, objects, tell).catch(
            (error: unknown) => {
              console.error("A push failed inside the platform:", error);
              tell("bb box could not install this push.");
              return false;
            },
          );
          line({ accept: accepted });
          response.end();
        });
      };

      /** What a push does: only `main` is installed, and the push is accepted only if it went live. */
      const decide = async (
        push: Push,
        refs: ReadonlyArray<{ ref: string; old: string; new: string }>,
        objects: Record<string, string>,
        tell: (text: string) => void,
      ) => {
        const others = refs
          .filter((ref) => ref.ref !== "refs/heads/main")
          .map((ref) => ref.ref.replace(/^refs\/(heads|tags)\//, ""));
        if (others.length > 0) {
          tell(
            `Only main is installed: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} kept, and nothing is installed from ${others.length === 1 ? "it" : "them"}.`,
          );
        }
        const main = refs.find((ref) => ref.ref === "refs/heads/main");
        if (main === undefined) return true;
        const name = apps.byId(push.id)?.name ?? push.id;
        if (zero.test(main.new)) {
          tell(
            `Deleting main is refused: it is what ${name} is installed from. Remove the app on the Apps page in Settings instead.`,
          );
          return false;
        }
        const now = mainTip(dataDir, push.id);
        if ((now ?? "") !== (zero.test(main.old) ? "" : main.old)) {
          tell(
            "main moved since you fetched it: fetch, rebase or merge, and push again.",
          );
          return false;
        }
        if (!callers.stillAllowed(push.caller)) {
          tell(
            "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
          );
          return false;
        }
        tell(`Installing commit ${main.new.slice(0, 7)}.`);
        const exit = await Effect.runPromiseExit(
          installs.install(
            commitArchive(dataDir, push.repo, main.new, objects),
            { id: push.caller.member.id, role: push.caller.member.role },
            { source: "git", commit: main.new, repository: push.id },
            // A build's lines, as it prints them.
            tell,
          ),
          { signal: push.stop.signal },
        );
        if (Exit.isSuccess(exit)) {
          tell(exit.value.message);
          return true;
        }
        const failed = exit.cause.reasons.find(
          (reason) => reason._tag === "Fail",
        );
        if (failed !== undefined && failed.error instanceof Refused) {
          tell(failed.error.message);
        } else {
          if (!push.stop.signal.aborted)
            console.error("A push failed inside the platform:", exit.cause);
          tell("bb box could not install this push.");
        }
        return false;
      };

      const door = GitDoor.of({ serve, hook, version });
      front.serveGit(door);
      return door;
    }),
  );
}
