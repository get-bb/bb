import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Resource, ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  countChecks,
  DEFAULT_CADENCE,
  nextRefreshAt,
  unwatchedSteps,
  parsePullRequestUrl,
  placeFrom,
  repositoryOfRemote,
  ghViewCommand,
  reviewOf,
  stateFromGh,
} from "../github/api.ts"
import { fakeGithub } from "./fake-github.ts"
import { type Bb, callTool, deployment, newThread } from "./helpers.ts"
import { pairedComputer } from "./paired.ts"

// Everything here runs against the fake GitHub in `fake-github.ts`. None of it has been run
// against GitHub itself.

const TOKEN = "ghp_Sawyer0123456789abcdef"
const DEVICE_TOKEN = "gho_Device0123456789abcdef"
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async <T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 8000,
): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (done(value) || Date.now() > end) return value
    await wait(50)
  }
}

describe("reading GitHub", () => {
  it("looks often while a thread is worked in, seldom after, with a clock that is handed in", () => {
    const cadence = {
      ...DEFAULT_CADENCE,
      activeMs: 60_000,
      idleMs: 300_000,
      activeForMs: 3_600_000,
    }
    const start = 1_000_000
    // Worked in a minute ago: a minute after the last look.
    expect(nextRefreshAt({ refreshedAt: start, activityAt: start }, start + 10_000, cadence)).toBe(
      start + 60_000,
    )
    // Quiet for over an hour: five minutes after the last look.
    const later = start + 3_700_000
    expect(nextRefreshAt({ refreshedAt: later - 1000, activityAt: start }, later, cadence)).toBe(
      later - 1000 + 300_000,
    )
    // Overdue is now, never the past.
    expect(nextRefreshAt({ refreshedAt: 0, activityAt: start }, later, cadence)).toBe(later)
  })

  it("looks less and less often at a quiet thread nobody has open, and soon again once one does", () => {
    const minute = 60_000
    const hour = 60 * minute
    const start = 1_000_000
    const every = (quiet: number, watched: boolean) =>
      nextRefreshAt(
        { refreshedAt: start + quiet, activityAt: start },
        start + quiet,
        DEFAULT_CADENCE,
        watched,
      ) -
      (start + quiet)
    // Worked in within the hour: every minute, looked at or not.
    expect(every(10 * minute, false)).toBe(minute)
    // Quiet for an hour, two hours, a day: five minutes, half an hour, two hours.
    expect(every(90 * minute, false)).toBe(5 * minute)
    expect(every(2 * hour, false)).toBe(30 * minute)
    expect(every(23 * hour, false)).toBe(30 * minute)
    expect(every(24 * hour, false)).toBe(2 * hour)
    expect(every(30 * 24 * hour, false)).toBe(2 * hour)
    // With someone looking it is never less often than every five minutes.
    expect(every(30 * 24 * hour, true)).toBe(5 * minute)
    // Opened after days of being left alone, with the last look an hour old: looked at now.
    const now = start + 3 * 24 * hour
    const last = { refreshedAt: now - hour, activityAt: start }
    expect(nextRefreshAt(last, now, DEFAULT_CADENCE, false)).toBe(now + hour)
    expect(nextRefreshAt(last, now, DEFAULT_CADENCE, true)).toBe(now)

    // As a deployment writes the steps, in any order; anything else is not taken.
    expect(unwatchedSteps("86400000:7200000, 7200000:1800000")).toEqual(DEFAULT_CADENCE.unwatched)
    expect(unwatchedSteps(undefined)).toBeUndefined()
    expect(unwatchedSteps("often")).toBeUndefined()
    expect(unwatchedSteps("100:0")).toBeUndefined()
  })

  it("counts statuses and check runs together, and takes each reviewer's last word", () => {
    expect(countChecks({ statuses: [] }, { check_runs: [] }).state).toBe("none")
    expect(
      countChecks(
        { statuses: [{ state: "success" }] },
        { check_runs: [{ status: "in_progress" }] },
      ),
    ).toEqual({ state: "pending", passing: 1, failing: 0, pending: 1 })
    expect(
      countChecks(
        { statuses: [{ state: "failure" }] },
        { check_runs: [{ status: "completed", conclusion: "success" }] },
      ).state,
    ).toBe("failing")
    expect(
      countChecks(null, { check_runs: [{ status: "completed", conclusion: "skipped" }] }).state,
    ).toBe("passing")
    const by = (login: string, state: string) => ({ user: { login }, state })
    expect(reviewOf([by("a", "CHANGES_REQUESTED"), by("a", "APPROVED")], 0)).toBe("approved")
    expect(reviewOf([by("a", "APPROVED"), by("b", "CHANGES_REQUESTED")], 0)).toBe(
      "changes_requested",
    )
    expect(reviewOf([by("a", "COMMENTED")], 1)).toBe("review_required")
    expect(reviewOf([], 0)).toBeNull()
  })

  it("takes a pull request's address and a remote's apart", () => {
    const place = placeFrom({})
    expect(parsePullRequestUrl("see https://github.com/acme/widgets/pull/12/files", place)).toEqual(
      {
        host: "github.com",
        owner: "acme",
        repo: "widgets",
        number: 12,
        url: "https://github.com/acme/widgets/pull/12",
      },
    )
    expect(parsePullRequestUrl("https://gitlab.com/acme/widgets/pull/12", place)).toBeNull()
    expect(repositoryOfRemote("git@github.com:acme/widgets.git")).toEqual({
      owner: "acme",
      repo: "widgets",
    })
    expect(repositoryOfRemote("https://github.com/acme/widgets")).toEqual({
      owner: "acme",
      repo: "widgets",
    })
    expect(repositoryOfRemote("/tmp/remote.git")).toBeNull()
  })
})

describe("what `gh pr view` prints", () => {
  const printed = (change: object = {}) =>
    JSON.stringify({
      state: "OPEN",
      isDraft: false,
      title: "Fix the flake",
      headRefName: "fix",
      baseRefName: "main",
      headRefOid: "abc123",
      mergedAt: null,
      closedAt: null,
      updatedAt: "2026-10-14T10:00:00Z",
      reviewDecision: "REVIEW_REQUIRED",
      statusCheckRollup: [
        { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
        { __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" },
        { __typename: "StatusContext", state: "SUCCESS" },
      ],
      mergeable: "MERGEABLE",
      author: { login: "noah" },
      ...change,
    })

  it("is a pull request's state, in the words the API's answer is kept in", () => {
    expect(stateFromGh(printed(), 5)).toEqual({
      title: "Fix the flake",
      state: "open",
      draft: false,
      mergeable: "mergeable",
      review: "review_required",
      checks: { state: "pending", passing: 2, failing: 0, pending: 1 },
      head: "fix",
      base: "main",
      headSha: "abc123",
      author: "noah",
      updatedAt: Date.parse("2026-10-14T10:00:00Z"),
      mergedAt: null,
      closedAt: null,
      syncedAt: 5,
    })
    expect(
      stateFromGh(printed({ state: "CLOSED", closedAt: "2026-10-14T11:00:00Z" }), 5),
    ).toMatchObject({
      state: "closed",
      closedAt: Date.parse("2026-10-14T11:00:00Z"),
      mergedAt: null,
    })
    const merged = {
      state: "MERGED",
      mergedAt: "2026-10-14T12:00:00Z",
      closedAt: "2026-10-14T12:00:00Z",
    }
    expect(stateFromGh(printed(merged), 5)).toMatchObject({
      state: "merged",
      mergedAt: Date.parse("2026-10-14T12:00:00Z"),
    })
    expect(
      stateFromGh(
        printed({
          reviewDecision: "",
          mergeable: "CONFLICTING",
          isDraft: true,
          statusCheckRollup: [
            { __typename: "StatusContext", state: "FAILURE" },
            { __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" },
          ],
        }),
        5,
      ),
    ).toMatchObject({
      review: null,
      mergeable: "conflicting",
      draft: true,
      checks: { state: "failing", passing: 1, failing: 1, pending: 0 },
    })
  })

  it("is asked of a `gh` in the places a person's is usually in, where the machine's PATH does not name it", () => {
    // A machine's home with `gh` in `~/.local/bin`, and a PATH with nothing on it at all,
    // as a daemon started from a desktop session has a PATH with little on it.
    const home = mkdtempSync(join(tmpdir(), "docode-gh-home-"))
    try {
      mkdirSync(join(home, ".local", "bin"), { recursive: true })
      writeFileSync(
        join(home, ".local", "bin", "gh"),
        `#!/bin/sh\nprintf '%s' '{"state":"MERGED","mergedAt":"2026-10-14T12:00:00Z","title":"asked: '"$3"'"}'\n`,
        { mode: 0o755 },
      )
      const command = ghViewCommand("https://github.com/acme/tools/pull/9")
      expect(command).toContain("gh pr view 'https://github.com/acme/tools/pull/9' --json state,")
      const printed = execFileSync("/bin/sh", ["-c", command], {
        env: { PATH: "/nonexistent", HOME: home },
        encoding: "utf8",
      })
      expect(stateFromGh(printed, 5)).toMatchObject({
        state: "merged",
        title: "asked: https://github.com/acme/tools/pull/9",
      })
      // The machine's own PATH still comes first.
      expect(command.startsWith('PATH="$PATH:$HOME/.local/bin:')).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("is nothing where `gh` said something else", () => {
    for (const not of [
      "",
      "gh: To get started with GitHub CLI, please run: gh auth login",
      "{",
      "[]",
      '{"state":"WEIRD"}',
      "null",
    ]) {
      expect(stateFromGh(not, 5), not).toBeUndefined()
    }
  })
})

describe("the pull requests of a thread whose owner has not connected GitHub", () => {
  let bb: Bb
  const closing: (() => void)[] = []
  /** A `gh` of this test's own, first on the PATH: it prints what it is given to, or fails as one not signed in. */
  const bin = mkdtempSync(join(tmpdir(), "docode-fake-gh-"))
  const path = process.env.PATH
  const answerFor = (number: number) => join(bin, `answer-${number}.json`)
  const answer = (number: number, body: object | null) =>
    body === null
      ? rmSync(answerFor(number), { force: true })
      : writeFileSync(answerFor(number), JSON.stringify(body))
  const calls = (number: number) =>
    (existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8") : "")
      .split("\n")
      .filter((line) => line.includes(`/pull/${number} `))
  const open = (change: object = {}) => ({
    state: "OPEN",
    isDraft: false,
    title: "Fix the flake",
    headRefName: "fix",
    baseRefName: "main",
    headRefOid: "abc123",
    mergedAt: null,
    closedAt: null,
    updatedAt: new Date().toISOString(),
    reviewDecision: "",
    statusCheckRollup: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }],
    mergeable: "MERGEABLE",
    author: { login: "sawyer" },
    ...change,
  })
  const prs = async (threadId: string) =>
    (
      await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`)
    ).resources.filter((one) => one.kind === "pull-request")
  const summary = (threadId: string) =>
    bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`)
  const track = (threadId: string, number: number) =>
    callTool(bb, threadId, "pull_request", {
      action: "track",
      url: `https://github.com/acme/tools/pull/${number}`,
    })

  beforeAll(async () => {
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$* " >> ${bin}/calls`,
        `number=$(echo "$3" | sed 's#.*/##')`,
        `[ -f "${bin}/answer-$number.json" ] || { echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2; exit 4; }`,
        `cat "${bin}/answer-$number.json"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${path}`
    bb = await deployment({
      DOCODE_SANDBOX: "local",
      DOCODE_GITHUB_FRESH_MS: "1",
      DOCODE_GITHUB_REFRESH_MS: "150",
      DOCODE_GITHUB_REFRESH_IDLE_MS: "150",
      DOCODE_GITHUB_UNREADABLE_MS: "2000",
    })
    const laptop = await pairedComputer(bb, "laptop")
    closing.push(laptop.close)
  })
  afterAll(async () => {
    for (const close of closing) close()
    await wait(20)
    await bb.close()
    process.env.PATH = path
    rmSync(bin, { recursive: true, force: true })
  })

  it("are read through `gh` on the owner's own computer, and the thread settles by itself when one is closed", async () => {
    const thread = await newThread(bb)
    await callTool(bb, thread.id, "machines", { action: "use", name: "laptop" })
    expect(await bb.api("sawyer", "GET", `/api/v1/github/${thread.id}/status`)).toEqual({
      connected: false,
    })
    answer(9, open({ reviewDecision: "REVIEW_REQUIRED" }))
    await track(thread.id, 9)
    // Tracked with what `gh` said of it, asked by its address and for these fields alone.
    expect((await prs(thread.id))[0]).toMatchObject({
      title: "acme/tools#9: Fix the flake",
      state: {
        state: "open",
        review: "review_required",
        checks: { state: "passing", passing: 1 },
        head: "fix",
        base: "main",
        closedAt: null,
      },
    })
    expect(calls(9)[0]).toMatch(
      /^pr view https:\/\/github\.com\/acme\/tools\/pull\/9 --json state,isDraft,title,/,
    )
    const before = await until(
      () => summary(thread.id),
      (one) => one.facts?.pullRequests?.[0]?.head === "fix",
    )
    expect(before.facts!.pullRequests![0]).toMatchObject({ state: "open", number: 9 })
    expect(before.settledAt).toBeNull()

    // Closed without being merged, after the last thing a person wrote here: the thread hears
    // of it at its next look and settles by itself, as it does for one that was merged.
    answer(9, open({ state: "CLOSED", closedAt: new Date(Date.now() + 1000).toISOString() }))
    const settled = await until(
      () => summary(thread.id),
      (one) => one.settledBy === "auto",
    )
    expect(settled.facts!.pullRequests![0]).toMatchObject({ state: "closed" })
    expect(settled.settledBy).toBe("auto")
    // It is over: nothing asks about it again.
    const asked = calls(9).length
    await wait(600)
    expect(calls(9).length).toBe(asked)
  }, 30_000)

  it("are left for a while where `gh` will not show them, and are never asked about on a sandbox", async () => {
    // On a sandbox there is no `gh` of anybody's: it is not run, and the pull request is
    // tracked with nothing known of it.
    const boxed = await newThread(bb)
    await callTool(bb, boxed.id, "bash", { command: "echo here" })
    await track(boxed.id, 11)
    await wait(600)
    expect(calls(11)).toEqual([])
    expect((await prs(boxed.id))[0]!.state).toBeUndefined()

    // On the owner's computer with `gh` not signed in: asked as it is tracked and at the
    // look that follows, and then left alone, not asked every time the clock comes round.
    const thread = await newThread(bb)
    await callTool(bb, thread.id, "machines", { action: "use", name: "laptop" })
    answer(12, null)
    await track(thread.id, 12)
    await wait(900)
    expect((await prs(thread.id))[0]!.state).toBeUndefined()
    expect(calls(12).length).toBeGreaterThanOrEqual(1)
    expect(calls(12).length).toBeLessThanOrEqual(2)
    // After a while it is asked again; `gh` has been signed in since, and the state is read.
    answer(12, open({ title: "Signed in now" }))
    const read = await until(
      () => prs(thread.id),
      (all) => (all[0]?.state as { state?: string } | undefined)?.state === "open",
      6000,
    )
    expect(read[0]).toMatchObject({
      title: "acme/tools#12: Signed in now",
      state: { state: "open" },
    })
  }, 30_000)
})

describe("a person's GitHub", () => {
  let bb: Bb
  let gh: Awaited<ReturnType<typeof fakeGithub>>
  let team: string
  const closing: (() => void)[] = []
  const said: string[] = []
  const api = async <T>(user: string, method: string, path: string, body?: unknown): Promise<T> => {
    const response = await bb.request(user, method, `/api/v1${path}`, body)
    const text = await response.text()
    said.push(text)
    if (!response.ok) throw new Error(`${response.status} ${text}`)
    return JSON.parse(text) as T
  }
  const bash = (threadId: string, command: string, user = "sawyer", machine?: string) =>
    callTool(bb, threadId, "bash", { command, ...(machine === undefined ? {} : { machine }) }, user)
  const prs = async (threadId: string, user = "sawyer") =>
    (await api<{ resources: Resource[] }>(user, "GET", `/resources/${threadId}`)).resources.filter(
      (one) => one.kind === "pull-request",
    )
  const summary = (threadId: string) => api<ThreadSummary>("sawyer", "GET", `/threads/${threadId}`)

  beforeAll(async () => {
    gh = await fakeGithub()
    gh.user(TOKEN, "sawyerhood", 4242, { name: "Sawyer Hood" })
    gh.user(DEVICE_TOKEN, "maya-dev", 77, { email: "maya@example.dev" })
    bb = await deployment({
      DOCODE_SANDBOX: "local",
      DOCODE_GITHUB_API_URL: gh.url,
      DOCODE_GITHUB_WEB_URL: gh.url,
      DOCODE_GITHUB_CLIENT_ID: "test-client",
      DOCODE_GITHUB_FRESH_MS: "1",
      DOCODE_GITHUB_REFRESH_MS: "150",
      DOCODE_GITHUB_REFRESH_IDLE_MS: "150",
    })
    await bb.person("maya")
    const made = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Team",
    })
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${made.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)!}/accept`,
    )
    team = made.id
  })
  afterAll(async () => {
    for (const close of closing) close()
    await wait(20)
    await bb.close()
    await gh.close()
  })

  it("connects with a token GitHub knows, and refuses one it does not", async () => {
    // Not connected, and this server has an app to sign in through, so a code can be had.
    expect(await api("sawyer", "GET", "/github/connection")).toEqual({
      connected: false,
      deviceFlow: true,
    })
    const refused = await bb.request("sawyer", "POST", "/api/v1/github/connection", {
      token: "ghp_nobody00000000",
    })
    expect(refused.status).toBe(400)
    const connection = await api<Record<string, unknown>>("sawyer", "POST", "/github/connection", {
      token: TOKEN,
    })
    expect(connection).toMatchObject({
      connected: true,
      login: "sawyerhood",
      name: "Sawyer Hood",
      scopes: ["repo", "read:org"],
    })
    // What the settings page draws: who, their picture, what the token may do. Never the token.
    const read = await api<Record<string, unknown>>("sawyer", "GET", "/github/connection")
    expect(read).toEqual({
      connected: true,
      login: "sawyerhood",
      name: "Sawyer Hood",
      avatarUrl: `${gh.url}/avatars/sawyerhood`,
      scopes: ["repo", "read:org"],
      connectedAt: expect.any(Number),
      deviceFlow: true,
    })
    expect(connection).toEqual(read)
    expect(JSON.stringify(read)).not.toContain(TOKEN)
    // It is hers to see and nobody else's: Maya's own is not connected.
    expect(await api("maya", "GET", "/github/connection")).toEqual({
      connected: false,
      deviceFlow: true,
    })
  })

  it("lists the person's own pull requests, newest change first, and asks GitHub once a minute", async () => {
    const pull = (number: number, at: string, more: Record<string, unknown>) => ({
      number,
      title: `Change ${number}`,
      state: "open" as const,
      draft: false,
      merged: false,
      merged_at: null,
      closed_at: null,
      updated_at: at,
      mergeable: true,
      html_url: `${gh.url}/acme/site/pull/${number}`,
      user: { login: "sawyerhood" },
      head: { ref: `change-${number}`, sha: `acme-${number}` },
      base: { ref: "main" },
      requested_reviewers: [],
      ...more,
    })
    gh.pulls.set("acme/site#1", pull(1, "2026-11-01T10:00:00Z", { state: "closed", merged: true, merged_at: "2026-11-01T10:00:00Z" }))
    gh.pulls.set("acme/site#2", pull(2, "2026-11-03T10:00:00Z", { draft: true }))
    gh.pulls.set("acme/site#3", pull(3, "2026-11-02T10:00:00Z", { state: "closed" }))
    gh.pulls.set("acme/site#4", pull(4, "2026-11-04T10:00:00Z", { user: { login: "someone-else" } }))
    const searches = () => gh.seen.filter((one) => one.path === "/search/issues").length
    const before = searches()
    const listed = await api<{ connected: boolean; items: { number: number; state: string }[]; nextPage: number | null }>(
      "sawyer",
      "GET",
      "/github/pull-requests",
    )
    expect(listed.connected).toBe(true)
    expect(listed.nextPage).toBeNull()
    const acme = listed.items.filter((one: any) => one.repo === "site")
    expect(acme.map((one) => [one.number, one.state])).toEqual([
      [2, "draft"],
      [3, "closed"],
      [1, "merged"],
    ])
    expect(acme[0]).toMatchObject({
      owner: "acme",
      repo: "site",
      title: "Change 2",
      url: `${gh.url}/acme/site/pull/2`,
      updatedAt: Date.parse("2026-11-03T10:00:00Z"),
      mergedAt: null,
    })
    // Asked again within the minute, GitHub is not.
    await api("sawyer", "GET", "/github/pull-requests")
    expect(searches()).toBe(before + 1)
    // With a moment to count merges from: one more search, for the count alone.
    const counted = await api<{ mergedSinceCount?: number }>(
      "sawyer",
      "GET",
      `/github/pull-requests?mergedSince=${Date.parse("2026-11-01T00:00:00Z")}`,
    )
    expect(counted.mergedSinceCount).toBe(1)
    expect(searches()).toBe(before + 3)
    // Someone who has not connected is told so, and GitHub is not asked.
    expect(await api("maya", "GET", "/github/pull-requests")).toEqual({
      connected: false,
      items: [],
      nextPage: null,
    })
    expect(searches()).toBe(before + 3)
    for (const key of ["acme/site#1", "acme/site#2", "acme/site#3", "acme/site#4"]) gh.pulls.delete(key)
  })

  it("connects by a code typed in at GitHub", async () => {
    const started = await api<{ userCode: string; verificationUri: string; interval: number }>(
      "maya",
      "POST",
      "/github/connection/device",
    )
    expect(started).toMatchObject({
      userCode: "WDJB-MJHT",
      verificationUri: `${gh.url}/login/device`,
      interval: 1,
    })
    expect(JSON.stringify(started)).not.toContain(gh.device.code)
    expect(await api("maya", "POST", "/github/connection/device/poll")).toEqual({
      status: "pending",
      interval: 1,
    })
    gh.device.token = DEVICE_TOKEN
    expect(await api("maya", "POST", "/github/connection/device/poll")).toMatchObject({
      status: "done",
      connection: { connected: true, login: "maya-dev", deviceFlow: true },
    })
    await api("maya", "DELETE", "/github/connection")
    expect(await api("maya", "GET", "/github/connection")).toEqual({
      connected: false,
      deviceFlow: true,
    })
  })

  it("says that no code can be had where the server has no GitHub app, and refuses to start one", async () => {
    const plain = await deployment({ DOCODE_GITHUB_API_URL: gh.url, DOCODE_GITHUB_WEB_URL: gh.url })
    try {
      const read = async (method: string, path: string, body?: unknown) => {
        const response = await plain.request("sawyer", method, `/api/v1${path}`, body)
        return { status: response.status, json: JSON.parse(await response.text()) }
      }
      expect((await read("GET", "/github/connection")).json).toEqual({
        connected: false,
        deviceFlow: false,
      })
      const started = await read("POST", "/github/connection/device")
      expect(started.status).toBeGreaterThanOrEqual(400)
      expect(started.json.error).toContain("personal access token")
      // A token still connects, and the answer goes on saying that a code cannot be had.
      expect((await read("POST", "/github/connection", { token: TOKEN })).json).toMatchObject({
        connected: true,
        login: "sawyerhood",
        deviceFlow: false,
      })
    } finally {
      await plain.close()
    }
  })

  it("says who the owner is in their thread's commands on a machine the workspace shares, and keeps the token out", async () => {
    const thread = await newThread(bb)
    const ran = await bash(
      thread.id,
      `printf %s "$GH_TOKEN" | wc -c; echo "gh=$GH_TOKEN github=$GITHUB_TOKEN prompt=$GIT_TERMINAL_PROMPT"; echo "who=$GIT_AUTHOR_NAME <$GIT_AUTHOR_EMAIL> / $GIT_COMMITTER_NAME <$GIT_COMMITTER_EMAIL>"; printf 'protocol=https\\nhost=${gh.host}\\n\\n' | git credential fill; echo "dotfiles=$(ls -a | grep -c -e gitconfig -e git-credentials)"`,
    )
    const output = String(ran.call.output)
    // The machine is the workspace's: a teammate's thread could read a command's environment.
    expect(output.trim().split("\n")[0]!.trim()).toBe("0")
    expect(output).toContain("gh= github= prompt=")
    expect(output).toContain(
      "who=Sawyer Hood <4242+sawyerhood@users.noreply.github.com> / Sawyer Hood <4242+sawyerhood@users.noreply.github.com>",
    )
    // Git is given no credential for the host there, and nothing is on disk.
    expect(output).not.toContain("username=x-access-token")
    expect(output).toContain("dotfiles=0")
    expect(JSON.stringify(ran.state)).not.toContain(TOKEN)
    expect(await api("sawyer", "GET", `/github/${thread.id}/status`)).toEqual({
      connected: true,
      login: "sawyerhood",
    })
  })

  it("gives a teammate's thread nothing, and a person's own computer nothing", async () => {
    const mayas = await newThread(bb, "maya", { workspaceId: team })
    const hers = await bash(
      mayas.id,
      'echo "gh=${GH_TOKEN:-none} count=${GIT_CONFIG_COUNT:-none}"',
      "maya",
    )
    expect(hers.call.output).toContain("gh=none count=none")
    expect(await api("maya", "GET", `/github/${mayas.id}/status`)).toEqual({ connected: false })
    const refused = await callTool(
      bb,
      mayas.id,
      "pull_request",
      { action: "open", title: "x" },
      "maya",
    )
    expect(refused.call.status).toBe("error")
    expect(String(refused.call.output)).toContain("has not connected GitHub")

    const desk = await pairedComputer(bb, "desk")
    closing.push(desk.close)
    const thread = await newThread(bb)
    const there = await bash(
      thread.id,
      'echo "gh=${GH_TOKEN:-none} count=${GIT_CONFIG_COUNT:-none}"',
      "sawyer",
      "desk",
    )
    expect(there.call.output).toContain("gh=none count=none")
  })

  it("pushes, opens a pull request as the owner, and keeps the thread's facts up to date", async () => {
    const thread = await newThread(bb)
    const made = await bash(
      thread.id,
      'git init -q --bare remote.git && git init -q -b main widgets && cd widgets && git config user.email t@example.com && git config user.name Test && git remote add origin "$PWD/../remote.git" && echo one > a.txt && git add -A && git commit -q -m first && git push -q origin main && echo made',
    )
    expect(made.call.output).toContain("made")
    // The thread's own worktree and branch, as the agent starts work on a repository.
    const started = await callTool(bb, thread.id, "worktree", { repository: "widgets" })
    expect(started.call.status).toBe("done")
    const worktree = (
      await api<{ resources: Resource[] }>("sawyer", "GET", `/resources/${thread.id}`)
    ).resources.find((one) => one.kind === "worktree")!
    const branch = (worktree.data as { branch: string }).branch
    await bash(thread.id, "echo two > b.txt")
    await callTool(bb, thread.id, "commit", { resourceId: worktree.id, message: "Add b" })
    // The commit is by who the owner is at GitHub.
    const by = await bash(thread.id, "git log -1 --format='%an <%ae> / %cn <%ce>'")
    expect(by.call.output).toContain(
      "Sawyer Hood <4242+sawyerhood@users.noreply.github.com> / Sawyer Hood <4242+sawyerhood@users.noreply.github.com>",
    )

    const pushed = await callTool(bb, thread.id, "push", {})
    expect(String(pushed.call.output)).toContain(`Pushed ${branch} to origin`)
    expect(pushed.call.status).toBe("done")
    // The same as a button on the worktree, for a person.
    const button = await api<{ message: string }>(
      "sawyer",
      "POST",
      `/resources/${thread.id}/${worktree.id}/actions/push`,
    )
    expect(button.message).toBe(`Pushed ${branch} to origin.`)
    const onRemote = await bash(
      thread.id,
      `git --git-dir=../../remote.git log -1 --format=%s ${branch} 2>&1 || git --git-dir="$(git remote get-url origin)" log -1 --format=%s ${branch}`,
    )
    expect(onRemote.call.output).toContain("Add b")

    const opened = await callTool(bb, thread.id, "pull_request", {
      action: "open",
      repository: "acme/widgets",
      body: "What it does",
      draft: true,
    })
    expect(opened.call.status).toBe("done")
    expect(String(opened.call.output)).toContain(
      `Opened ${gh.url}/acme/widgets/pull/1 as sawyerhood`,
    )
    const pull = gh.pulls.get("acme/widgets#1")!
    expect(pull).toMatchObject({
      title: "Add b",
      user: { login: "sawyerhood" },
      head: { ref: branch },
      base: { ref: "main" },
      draft: true,
      body: "What it does",
    })

    const [tracked] = await prs(thread.id)
    expect(tracked).toMatchObject({
      kind: "pull-request",
      ownership: "owned",
      title: "acme/widgets#1: Add b",
      data: {
        host: gh.host,
        owner: "acme",
        repo: "widgets",
        number: 1,
        url: `${gh.url}/acme/widgets/pull/1`,
      },
      state: {
        state: "open",
        draft: true,
        head: branch,
        base: "main",
        author: "sawyerhood",
        review: null,
        checks: { state: "none" },
      },
    })
    const facts = await until(
      () => summary(thread.id),
      (one) => one.facts?.pullRequests?.length === 1,
    )
    expect(facts.facts!.pullRequests![0]).toMatchObject({
      url: `${gh.url}/acme/widgets/pull/1`,
      owner: "acme",
      repo: "widgets",
      number: 1,
      title: "Add b",
      state: "open",
      draft: true,
      checks: "none",
    })

    // Opening it again finds the one that is there instead of failing.
    const again = await api<{ created: boolean; number: number }>(
      "sawyer",
      "POST",
      `/github/${thread.id}/pull-requests`,
      { repository: "acme/widgets" },
    )
    expect(again).toMatchObject({ created: false, number: 1 })
    expect(await prs(thread.id)).toHaveLength(1)

    // Unchanged: every request is answered "not modified", and nothing is written.
    await wait(400)
    const before = (await prs(thread.id))[0]!
    const same = await api<{
      checked: number
      changed: number
      notModified: number
      requests: number
    }>("sawyer", "POST", `/github/${thread.id}/refresh`)
    expect(same).toEqual({ checked: 1, changed: 0, notModified: 3, requests: 3 })
    expect((await prs(thread.id))[0]).toEqual(before)

    // Checks and a review arrive; the thread's alarm reads them with nobody asking.
    gh.statuses.set("sha-1", [{ state: "success" }])
    gh.runs.set("sha-1", [{ status: "completed", conclusion: "success" }])
    gh.reviews.set("acme/widgets#1", [{ user: { login: "maya-dev" }, state: "APPROVED" }])
    gh.change("acme/widgets#1", { draft: false })
    const passing = await until(
      () => summary(thread.id),
      (one) => one.facts?.pullRequests?.[0]?.checks === "passing",
    )
    expect(passing.facts!.pullRequests![0]).toMatchObject({
      state: "open",
      draft: false,
      checks: "passing",
      review: "approved",
    })
    expect((await prs(thread.id))[0]!.state).toMatchObject({
      checks: { state: "passing", passing: 2, failing: 0, pending: 0 },
    })
    expect(passing.settledAt).toBeNull()

    // Merged after the last thing a person wrote: the thread settles by itself.
    gh.change("acme/widgets#1", {
      state: "closed",
      merged: true,
      merged_at: new Date(Date.now() + 1000).toISOString(),
      closed_at: new Date(Date.now() + 1000).toISOString(),
    })
    const settledNow = await until(
      () => summary(thread.id),
      (one) => one.settledBy === "auto",
      40_000,
    )
    expect(settledNow.facts!.pullRequests![0]).toMatchObject({ state: "merged" })
    expect(settledNow.settledBy).toBe("auto")
    // It is over: nothing asks GitHub about it any more.
    await wait(300)
    const asked = gh.seen.length
    await wait(500)
    expect(gh.seen.length).toBe(asked)
  }, 90_000)

  it("tracks a pull request by its address, and does not settle while work is live or the setting is off", async () => {
    gh.pulls.set("acme/tools#7", {
      number: 7,
      title: "Fix the thing",
      state: "open",
      draft: false,
      merged: false,
      merged_at: null,
      closed_at: null,
      updated_at: new Date().toISOString(),
      mergeable: false,
      html_url: `${gh.url}/acme/tools/pull/7`,
      user: { login: "someone" },
      head: { ref: "fix", sha: "sha-t7" },
      base: { ref: "main" },
      requested_reviewers: [{}],
    })
    gh.runs.set("sha-t7", [{ status: "completed", conclusion: "failure" }])
    const merge = (key: string) =>
      gh.change(key, {
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now() + 1000).toISOString(),
      })

    // Live background work keeps a thread from settling, as it does for inactivity.
    const busy = await newThread(bb)
    await callTool(bb, busy.id, "pull_request", {
      action: "track",
      url: `${gh.url}/acme/tools/pull/7`,
    })
    expect((await prs(busy.id))[0]).toMatchObject({
      ownership: "referenced",
      state: {
        state: "open",
        mergeable: "conflicting",
        review: "review_required",
        checks: { state: "failing", failing: 1 },
      },
    })
    await callTool(bb, busy.id, "bash", { command: "sleep 3", run_in_background: true })
    merge("acme/tools#7")
    const merged = await until(
      () => summary(busy.id),
      (one) => one.facts?.pullRequests?.[0]?.state === "merged",
    )
    expect(merged.facts!.pullRequests![0]!.state).toBe("merged")
    // The agent's tool tracked it, so nobody is named as having linked it.
    expect((await prs(busy.id))[0]!.data).toMatchObject({ linkedBy: "agent" })
    expect(merged.facts!.pullRequests![0]).not.toHaveProperty("trackedBy")
    expect(merged.settledAt).toBeNull()
    // The command ends, the thread comes to rest, and it settles when it is next looked at.
    const rested = await until(
      () => summary(busy.id),
      (one) => one.settledBy === "auto",
      40_000,
    )
    expect(rested.settledBy).toBe("auto")

    // With the workspace's setting off, a merge settles nothing.
    await api("sawyer", "PATCH", `/workspaces/${encodeURIComponent("personal:sawyer")}/settings`, {
      autoSettleOnMerge: false,
    })
    gh.pulls.set("acme/tools#8", {
      ...gh.pulls.get("acme/tools#7")!,
      number: 8,
      state: "open",
      merged: false,
      merged_at: null,
      html_url: `${gh.url}/acme/tools/pull/8`,
    })
    const off = await newThread(bb)
    await api("sawyer", "POST", `/github/${off.id}/pull-requests/track`, {
      url: `${gh.url}/acme/tools/pull/8`,
    })
    // A person linked this one, and the list and the thread's facts say so. The agent tracking
    // it again afterwards does not make it the agent's.
    expect((await prs(off.id))[0]!.data).toMatchObject({ linkedBy: "user" })
    await callTool(bb, off.id, "pull_request", {
      action: "track",
      url: `${gh.url}/acme/tools/pull/8`,
    })
    expect((await prs(off.id)).map((one) => (one.data as { linkedBy?: string }).linkedBy)).toEqual([
      "user",
    ])
    merge("acme/tools#8")
    const linked = await until(
      () => summary(off.id),
      (one) => one.facts?.pullRequests?.[0]?.state === "merged",
    )
    expect(linked.facts!.pullRequests![0]!.trackedBy).toBe("user")
    await wait(600)
    expect(await summary(off.id)).toMatchObject({ settledAt: null, settledBy: null })
    await api("sawyer", "PATCH", `/workspaces/${encodeURIComponent("personal:sawyer")}/settings`, {
      autoSettleOnMerge: true,
    })

    // A thread its owner settled is left alone: its open pull request is not asked about.
    gh.pulls.set("acme/tools#9", {
      ...gh.pulls.get("acme/tools#7")!,
      number: 9,
      state: "open",
      merged: false,
      merged_at: null,
      html_url: `${gh.url}/acme/tools/pull/9`,
    })
    const put = await newThread(bb)
    await api("sawyer", "POST", `/github/${put.id}/pull-requests/track`, {
      url: `${gh.url}/acme/tools/pull/9`,
    })
    await api("sawyer", "POST", `/threads/${put.id}/settle`, { settled: true })
    await wait(700)
    const asked = gh.seen.length
    await wait(600)
    expect(gh.seen.length).toBe(asked)
    expect((await prs(put.id))[0]!.state).toMatchObject({ state: "open" })
  }, 90_000)

  it("never gave the token back, to an operation or to a thread", async () => {
    expect(said.length).toBeGreaterThan(10)
    for (const text of said) {
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(DEVICE_TOKEN)
    }
    const audit = await (
      await bb.request("sawyer", "GET", "/api/v1/audit?workspaceId=personal:sawyer")
    ).text()
    expect(audit).not.toContain(TOKEN)
    const threads = await bb.api<{ threads?: ThreadSummary[] } | ThreadSummary[]>(
      "sawyer",
      "GET",
      "/api/v1/threads",
    )
    for (const thread of Array.isArray(threads) ? threads : (threads.threads ?? [])) {
      const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`)
      expect(JSON.stringify(state)).not.toContain(TOKEN)
    }
  })
})

describe("a quiet thread's pull requests", () => {
  let bb: Bb
  let gh: Awaited<ReturnType<typeof fakeGithub>>

  beforeAll(async () => {
    gh = await fakeGithub()
    gh.user(TOKEN, "sawyerhood", 4242)
    bb = await deployment({
      DOCODE_SANDBOX: "local",
      DOCODE_GITHUB_API_URL: gh.url,
      DOCODE_GITHUB_WEB_URL: gh.url,
      DOCODE_GITHUB_FRESH_MS: "1",
      DOCODE_GITHUB_REFRESH_MS: "100",
      DOCODE_GITHUB_REFRESH_IDLE_MS: "100",
      // Quiet a moment after anything happens in it, and from then looked at once an hour
      // while nobody has it open.
      DOCODE_GITHUB_ACTIVE_FOR_MS: "1",
      DOCODE_GITHUB_REFRESH_UNWATCHED: "1:3600000",
    })
    await bb.api("sawyer", "POST", "/api/v1/github/connection", { token: TOKEN })
  })
  afterAll(async () => {
    await bb.close()
    await gh.close()
  })

  it("are left alone while nobody has it open, and read at once when someone opens it", async () => {
    gh.pulls.set("acme/tools#21", {
      number: 21,
      title: "Before",
      state: "open",
      draft: false,
      merged: false,
      merged_at: null,
      closed_at: null,
      updated_at: new Date().toISOString(),
      mergeable: true,
      html_url: `${gh.url}/acme/tools/pull/21`,
      user: { login: "someone" },
      head: { ref: "fix", sha: "sha-t21" },
      base: { ref: "main" },
      requested_reviewers: [],
    })
    const titles = (resources: readonly Resource[]) =>
      resources.filter((one) => one.kind === "pull-request").map((one) => one.title)
    const read = async () =>
      titles(
        (await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${thread.id}`))
          .resources,
      )
    const thread = await newThread(bb)
    await bb.api("sawyer", "POST", `/api/v1/github/${thread.id}/pull-requests/track`, {
      url: `${gh.url}/acme/tools/pull/21`,
    })
    // The look that follows tracking it, and then nothing: the clock comes round every 100 ms
    // for a thread someone is looking at, and this one waits its hour.
    await wait(500)
    gh.change("acme/tools#21", { title: "After" })
    const asked = gh.seen.length
    await wait(700)
    expect(gh.seen.length).toBe(asked)
    expect(await read()).toEqual(["acme/tools#21: Before"])

    // Opened: read now, not at the end of the hour.
    const opened = Date.now()
    const state = await bb.follow(
      "sawyer",
      thread.id,
      (next) => titles(next.resources)[0] === "acme/tools#21: After",
      5_000,
    )
    expect(titles(state.resources)).toEqual(["acme/tools#21: After"])
    expect(Date.now() - opened).toBeLessThan(5_000)

    // Left again: it goes back to waiting.
    await wait(300)
    const after = gh.seen.length
    await wait(700)
    expect(gh.seen.length).toBe(after)
  }, 30_000)
})

describe("the owner's GitHub token in a session on a place", () => {
  let bb: Bb
  let gh: Awaited<ReturnType<typeof fakeGithub>>
  let team = ""

  beforeAll(async () => {
    gh = await fakeGithub()
    gh.user(TOKEN, "sawyerhood", 4242, { name: "Sawyer Hood" })
    // No DOCODE_SANDBOX: each thread has a shell of its own, which is given the owner's token.
    bb = await deployment({ DOCODE_GITHUB_API_URL: gh.url, DOCODE_GITHUB_WEB_URL: gh.url })
    await bb.person("maya")
    team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Team" }))
      .id
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com"] },
    )
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)!}/accept`,
    )
    await bb.api("sawyer", "POST", "/api/v1/github/connection", { token: TOKEN })
  })
  afterAll(async () => {
    await bb.close()
    await gh.close()
  })

  const has = 'echo "gh=${GH_TOKEN:+set} github=${GITHUB_TOKEN:+set} who=$GIT_AUTHOR_NAME"'

  it("is on the shell of the owner's own thread, and not on a session's that everyone in the place steers", async () => {
    const solo = await newThread(bb, "sawyer", { workspaceId: team })
    const own = await callTool(bb, solo.id, "bash", { command: has })
    expect(own.call.output).toContain("gh=set github=set who=Sawyer Hood")

    const op = <T>(name: string, input: object) =>
      bb.api<T>("sawyer", "POST", `/api/v1/ops/channels.${name}`, { workspaceId: team, ...input })
    const place = await op<{ id: string }>("create", { name: "repos" })
    const asked = await op<{ session: { id: string } | null }>("post", {
      channelId: place.id,
      text: "@Agent hello",
    })
    const session = asked.session!.id
    await bb.follow("sawyer", session, (next) => !next.busy && next.messages.length >= 2)
    // Maya writes in it, as anyone in the channel may: the session runs as Sawyer, and his
    // token would be hers to read out of a command's environment.
    const hers = await callTool(bb, session, "bash", { command: has }, "maya")
    expect(hers.call.output).toContain("gh= github= who=Sawyer Hood")
    // Nor on a thread the session starts while answering Sawyer, which runs as him: what is
    // done there (a script left on the shell, say) is anyone's in the place to arrange.
    const started = await callTool(bb, session, "subthread", {
      action: "start",
      title: "look",
      task: `/tool bash ${JSON.stringify({ command: has })}`,
    })
    const id = /Started sub-thread (\S+),/.exec(started.call.output ?? "")?.[1]
    expect(id).toBeDefined()
    const below = await bb.follow(
      "sawyer",
      id!,
      (next) =>
        !next.busy && next.messages.some((one) => one.parts.some((part) => part.type === "tool")),
    )
    const output = below.messages.flatMap((one) => one.parts).find((part) => part.type === "tool")
    expect(String(output?.type === "tool" ? output.output : "")).toContain(
      "gh= github= who=Sawyer Hood",
    )
  })
})
