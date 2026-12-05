import type { AppDatabase } from "@bb-box/agents-runtime";

/** Ordered schema history of the app database. Append; never edit a shipped entry. */
/** How many migrations there are: the version the app tables are brought up to. */
export const schemaVersion = (): number => MIGRATIONS.length;

export const MIGRATIONS: readonly (readonly string[])[] = [
  [
    // A team: a workspace several people share. A personal workspace has no row; its id is made
    // from its owner's.
    `CREATE TABLE agents_workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE agents_members (
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, user_id)
    )`,
    "CREATE INDEX agents_members_by_user ON agents_members (user_id)",
    // Someone asked to join a team, by email or by GitHub account. The link they are sent holds
    // a token, of which only the hash is kept. A row is deleted once it is answered or withdrawn.
    `CREATE TABLE agents_invitations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      email TEXT,
      github_id TEXT,
      github_login TEXT,
      role TEXT NOT NULL,
      note TEXT,
      invited_by TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    "CREATE INDEX agents_invitations_by_workspace ON agents_invitations (workspace_id)",
    "CREATE INDEX agents_invitations_by_email ON agents_invitations (email)",
    "CREATE INDEX agents_invitations_by_github ON agents_invitations (github_id)",
    // The directory of threads: which workspace each is in, who may see it, and what a list
    // shows of it. The conversation itself is in the thread's own actor. `status`, `title` and
    // `updated_at` are written here by the thread whenever they change, so that a list is one
    // query and wakes no thread.
    `CREATE TABLE agents_threads (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      private INTEGER NOT NULL,
      created_by TEXT,
      parent_id TEXT,
      place TEXT,
      model TEXT NOT NULL,
      thinking TEXT NOT NULL,
      request_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      archived_at INTEGER
    )`,
    "CREATE INDEX agents_threads_by_workspace ON agents_threads (workspace_id, updated_at)",
    "CREATE INDEX agents_threads_by_parent ON agents_threads (parent_id)",
    "CREATE UNIQUE INDEX agents_threads_by_request ON agents_threads (workspace_id, created_by, request_id) WHERE request_id IS NOT NULL",
    // What one person keeps about one thread: when they last looked, and whether they pinned it.
    `CREATE TABLE agents_thread_users (
      thread_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at INTEGER,
      pinned_at INTEGER,
      PRIMARY KEY (thread_id, user_id)
    )`,
    "CREATE INDEX agents_thread_users_by_user ON agents_thread_users (user_id)",
    // What a person has chosen for their account, as opposed to for one thread.
    `CREATE TABLE agents_user_settings (
      user_id TEXT PRIMARY KEY,
      default_model TEXT,
      default_thinking TEXT
    )`,
    // A machine: one somebody paired, or one the app made for a workspace. Its daemon, where it
    // has one, authenticates with a token whose hash is stored.
    `CREATE TABLE agents_computers (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      hostname TEXT NOT NULL,
      home TEXT,
      machine_key TEXT,
      read_only INTEGER NOT NULL,
      shared INTEGER NOT NULL,
      token_hash TEXT UNIQUE,
      added_by_thread TEXT,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX agents_computers_by_workspace ON agents_computers (workspace_id, created_at)",
    "CREATE INDEX agents_computers_by_owner ON agents_computers (owner_id, created_at)",
    // A daemon asking to be paired, until a signed-in user confirms its code or it expires.
    `CREATE TABLE agents_pair_requests (
      code TEXT PRIMARY KEY,
      poll_hash TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      hostname TEXT NOT NULL,
      home TEXT NOT NULL,
      read_only INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      computer_id TEXT
    )`,
  ],
  [
    // An API token of the remote plugin: a person's, for one workspace, to read or to write.
    // Only the hash of its secret is stored, as with a daemon's.
    `CREATE TABLE agents_api_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      name TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      last_used_at INTEGER
    )`,
    "CREATE INDEX agents_api_tokens_by_workspace ON agents_api_tokens (workspace_id, created_at)",
  ],
  [
    // What a thread last said of itself, as JSON: its latest run, what it waits on a person
    // for, its latest message, its queue. A list shows it without waking the thread.
    "ALTER TABLE agents_threads ADD COLUMN facts TEXT",
  ],
  [
    // What a list shows of the thread beyond its own work: whose it is, whether it is settled
    // and who settled it, and when a person last wrote in it, which is what settling by itself
    // counts from. `unsettled_at` is its owner bringing it back, which holds until someone writes.
    "ALTER TABLE agents_threads ADD COLUMN owner_id TEXT",
    "ALTER TABLE agents_threads ADD COLUMN settled_at INTEGER",
    "ALTER TABLE agents_threads ADD COLUMN settled_by TEXT",
    "ALTER TABLE agents_threads ADD COLUMN unsettled_at INTEGER",
    "ALTER TABLE agents_threads ADD COLUMN auto_settle_disabled_at INTEGER",
    "ALTER TABLE agents_threads ADD COLUMN last_person_message_at INTEGER",
    "UPDATE agents_threads SET owner_id = created_by",
    // A thread another thread started is its parent's owner's. Once for each level there may be.
    ...[1, 2, 3].map(
      () => `UPDATE agents_threads SET owner_id =
               (SELECT p.owner_id FROM agents_threads p WHERE p.id = agents_threads.parent_id)
              WHERE owner_id IS NULL AND parent_id IS NOT NULL`,
    ),
    // One row for each person and thread, which was their read mark and their pin, is now also
    // what they are in it (owner, collaborator, watcher, or nothing but a reader) and where it
    // sits in their own inbox. `inbox_at` is when it came into their inbox, null while it is not.
    "ALTER TABLE agents_thread_users RENAME COLUMN read_at TO visited_at",
    "ALTER TABLE agents_thread_users ADD COLUMN role TEXT",
    "ALTER TABLE agents_thread_users ADD COLUMN inbox_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN pin_order_key TEXT",
    "ALTER TABLE agents_thread_users ADD COLUMN active_order_key TEXT",
    "ALTER TABLE agents_thread_users ADD COLUMN snoozed_until INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN snoozed_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN last_snooze_wake_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN settled_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN unsettled_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN created_at INTEGER",
    "ALTER TABLE agents_thread_users ADD COLUMN updated_at INTEGER",
    // Marking a thread unread used to be a look at time zero. Now it is no look at all.
    "UPDATE agents_thread_users SET visited_at = NULL WHERE visited_at = 0",
    // Whoever started a thread owns it, and it is in their inbox. One that another thread
    // started has no row of its own: it is listed under its parent.
    `INSERT INTO agents_thread_users (thread_id, user_id, role, inbox_at, created_at, updated_at)
       SELECT id, created_by, 'owner', created_at, created_at, created_at FROM agents_threads
        WHERE created_by IS NOT NULL AND parent_id IS NULL
       ON CONFLICT (thread_id, user_id) DO UPDATE SET role = 'owner', inbox_at = excluded.inbox_at`,
    // What a workspace has chosen for all its threads. A personal workspace has no row among
    // the teams, so these are kept by id on their own. No row is the defaults.
    `CREATE TABLE agents_workspace_settings (
      workspace_id TEXT PRIMARY KEY,
      auto_settle_after_days REAL,
      auto_settle_on_merge INTEGER NOT NULL
    )`,
  ],
  [
    // The modes a thread's composer once chose: how much its agent did without asking, and
    // whether it planned or did. Neither is read any more.
    "ALTER TABLE agents_threads ADD COLUMN runtime_mode TEXT",
    "ALTER TABLE agents_threads ADD COLUMN interaction_mode TEXT",
  ],
  [
    // Who has a stream of a thread open (its events, or a terminal of it), as the thread's
    // actor says when that changes. When someone may no longer read, only the threads named
    // here for them are told to end their streams. A row left by a process that stopped costs
    // one note to a thread with nothing to end, and goes with it.
    `CREATE TABLE agents_thread_streams (
      thread_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      opened_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, user_id)
    )`,
    "CREATE INDEX agents_thread_streams_user ON agents_thread_streams (user_id)",
  ],
  [
    // A browser, or the app on a phone's home screen, in which a person turned notifications
    // on: the address its push service gave it, which is where a message for it is posted,
    // and the keys a message for it is encrypted with. One row a browser; it is its person's
    // until someone else signs in to it and turns them on.
    `CREATE TABLE agents_push_devices (
      endpoint TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX agents_push_devices_by_user ON agents_push_devices (user_id)",
    // Until when a person is looking at the app somewhere, and which tab's socket said so
    // last: someone looking is told there, and their devices are left alone.
    `CREATE TABLE agents_push_attention (
      user_id TEXT PRIMARY KEY,
      until INTEGER NOT NULL,
      holder TEXT NOT NULL
    )`,
  ],
  [
    // An agent outside Agents (Claude Code, Codex, ChatGPT) that a person let in through the
    // MCP server's OAuth sign-in: the mcp plugin's. It acts as that person in one workspace,
    // as an API token does, and only the hashes of its access and refresh tokens are kept.
    `CREATE TABLE agents_mcp_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      redirect_host TEXT NOT NULL,
      access TEXT NOT NULL,
      access_hash TEXT NOT NULL UNIQUE,
      access_expires_at INTEGER NOT NULL,
      refresh_hash TEXT NOT NULL UNIQUE,
      refresh_expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    )`,
    "CREATE INDEX agents_mcp_grants_by_user ON agents_mcp_grants (user_id, workspace_id)",
    // A sign-in a person approved, until the agent trades it for tokens: a minute at most,
    // and once only.
    `CREATE TABLE agents_mcp_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      resource TEXT NOT NULL,
      access TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
  ],
  [
    // Where a person's next thread is started (`users.home`), and what was said of where one
    // thread about to be started lives (`threads.setDestination`), until it is made.
    "ALTER TABLE agents_user_settings ADD COLUMN home_workspace_id TEXT",
    "ALTER TABLE agents_user_settings ADD COLUMN home_private INTEGER",
    `CREATE TABLE agents_thread_destinations (
      user_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      start TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      private INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, thread_id, start)
    )`,
    // Both were the protocol front's, in its own table: what it kept is carried over.
    "CREATE TABLE IF NOT EXISTS agents_front (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    `INSERT INTO agents_user_settings (user_id, home_workspace_id, home_private)
       SELECT substr(key, 13), json_extract(value, '$.workspaceId'),
         CASE WHEN json_extract(value, '$.private') = 1 THEN 1 ELSE 0 END
       FROM agents_front WHERE key LIKE 'people:home:%' AND json_type(value, '$.workspaceId') = 'text'
       ON CONFLICT (user_id) DO UPDATE SET home_workspace_id = excluded.home_workspace_id,
         home_private = excluded.home_private`,
  ],
  [
    // How many messages each person wrote themselves, by the UTC hour (its start, in ms): what
    // the new thread page counts. Counted from here on; nothing before it is known.
    `CREATE TABLE agents_user_activity (
      user_id TEXT NOT NULL,
      hour INTEGER NOT NULL,
      messages INTEGER NOT NULL,
      PRIMARY KEY (user_id, hour)
    )`,
  ],
  [
    // The web app's own settings for each person (`users.appSettings`), kept as it encoded
    // them. They were the protocol front's, in its own table, which held nothing else that is
    // still needed once the front runs in the page: what it kept is carried over and it goes.
    "ALTER TABLE agents_user_settings ADD COLUMN app_settings TEXT",
    "CREATE TABLE IF NOT EXISTS agents_front (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    `INSERT INTO agents_user_settings (user_id, app_settings)
       SELECT substr(key, 10), value FROM agents_front
        WHERE substr(key, 1, 9) = 'settings:' AND json_valid(value)
       ON CONFLICT (user_id) DO UPDATE SET app_settings = excluded.app_settings`,
    "DROP TABLE agents_front",
  ],
  [
    // The web app's settings in Agents' own shape (`AppSettings` in @bb-box/agents-protocol) instead
    // of the former `ServerSettings`, which the app saved whole (its `providerInstances` among
    // them): the fields the app still has are carried over, renamed, and the rest dropped. A
    // `defaultModelSelection` the app never saved is left out, as `AppSettings` says.
    `UPDATE agents_user_settings SET app_settings = (
       WITH m(selection, kind) AS (
         SELECT json_extract(app_settings, '$.defaultModelSelection'),
                json_type(app_settings, '$.defaultModelSelection')
       ),
       base(doc) AS (
         SELECT json_patch('{}', json_object(
           'newThreadMode', json_extract(app_settings, '$.defaultRuntimeMode'),
           'followUp', json_extract(app_settings, '$.followUpBehavior'),
           'responseStreaming', json_extract(app_settings, '$.responseStreamingMode'),
           'compactIdleThreads', CASE json_type(app_settings, '$.compactIdleThreads')
             WHEN 'true' THEN json('true') WHEN 'false' THEN json('false') END,
           'favoriteModels', (
             SELECT json_group_array(json_extract(f.value, '$.model'))
               FROM json_each(app_settings, '$.favorites') AS f
              WHERE json_extract(f.value, '$.provider') = 'agents'
                AND json_type(f.value, '$.model') = 'text'
           )
         ))
       )
       SELECT CASE m.kind
         WHEN 'object' THEN json_set(base.doc, '$.newThreadModel', json_patch(
           json_object('model', json_extract(m.selection, '$.model')),
           json_object('thinking', (
             SELECT json_extract(o.value, '$.value') FROM json_each(m.selection, '$.options') AS o
              WHERE json_extract(o.value, '$.id') = 'reasoningEffort'
           ))
         ))
         WHEN 'null' THEN json_set(base.doc, '$.newThreadModel', json('null'))
         ELSE base.doc
       END
       FROM m, base
     )
     WHERE json_valid(app_settings) AND json_type(app_settings, '$.providerInstances') IS NOT NULL`,
  ],
  [
    // A thread no longer has a permission mode of its own: only its workspace's rules say what
    // its agent asks first for. The setting that chose one for new threads goes with it, and an
    // agent let in over MCP up to a mode is let in to act, as Full access was.
    "ALTER TABLE agents_threads DROP COLUMN runtime_mode",
    `UPDATE agents_user_settings SET app_settings = json_remove(app_settings, '$.newThreadMode')
      WHERE json_valid(app_settings)`,
    "UPDATE agents_mcp_grants SET access = 'full-access' WHERE access <> 'read-only'",
    "UPDATE agents_mcp_codes SET access = 'full-access' WHERE access <> 'read-only'",
  ],
  [
    // A person's picture (app/pictures.ts): which one they chose ('own', 'none', or null for
    // their GitHub account's), and one they uploaded, served at /api/v1/users/:id/picture.
    "ALTER TABLE agents_user_settings ADD COLUMN picture TEXT",
    `CREATE TABLE agents_user_pictures (
      user_id TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ],
  [
    // Who people are is the platform's now (bb box signs them in). What Agents keeps of them
    // is their name and address, as the platform last said them, for showing them to others. A
    // team is the one workspace the server is, whose members the platform says; invitations are
    // the platform's.
    `CREATE TABLE agents_people (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      seen_at INTEGER NOT NULL
    )`,
    "DROP TABLE agents_invitations",
  ],
  [
    // Everyone the platform removed from the workspace. Someone who comes back is given a new
    // id by the platform, so an id here is never admitted again: not by a call of theirs that was
    // already on its way when they were removed, nor by a member list read before it.
    `CREATE TABLE agents_removed_people (
      id TEXT PRIMARY KEY,
      removed_at INTEGER NOT NULL
    )`,
  ],
  [
    // A thread whose readers are changing: its topic says nothing until the platform has ended
    // the subscription of each person who lost it (`gateway/holds.ts`). A row a change wrote
    // and no revoke saw through is found again at the next start. One row for each change,
    // so that one change's revokes do not let go of another's.
    `CREATE TABLE agents_thread_holds (
      thread_id TEXT NOT NULL,
      token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, token)
    )`,
  ],
  [
    // Agents has no workspace of its own: one bb box server is one workspace, the platform's.
    // A thread is shared (every member's) or private (its owner's and the people they invite),
    // and nothing says which workspace anything is in. What the platform last said of a person
    // includes their role.
    "ALTER TABLE agents_people ADD COLUMN role TEXT NOT NULL DEFAULT 'member'",
    `UPDATE agents_people SET role = 'owner' WHERE id IN (
       SELECT user_id FROM agents_members WHERE role IN ('owner', 'admin'))`,
    "DROP TABLE agents_members",
    "DROP TABLE agents_workspaces",
    // What was someone's own space is their private threads.
    `UPDATE agents_threads SET private = 1, owner_id = COALESCE(owner_id, substr(workspace_id, 10))
      WHERE workspace_id LIKE 'personal:%'`,
    "DROP INDEX agents_threads_by_workspace",
    "DROP INDEX agents_threads_by_request",
    "ALTER TABLE agents_threads DROP COLUMN workspace_id",
    "CREATE INDEX agents_threads_by_updated ON agents_threads (updated_at)",
    "CREATE UNIQUE INDEX agents_threads_by_request ON agents_threads (created_by, request_id) WHERE request_id IS NOT NULL",
    // What the server has chosen for all its threads: one row, the team's. No row is the defaults.
    `CREATE TABLE agents_server_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      auto_settle_after_days REAL,
      auto_settle_on_merge INTEGER NOT NULL
    )`,
    `INSERT INTO agents_server_settings (id, auto_settle_after_days, auto_settle_on_merge)
       SELECT 1, auto_settle_after_days, auto_settle_on_merge FROM agents_workspace_settings
        WHERE workspace_id NOT LIKE 'personal:%' LIMIT 1`,
    "DROP TABLE agents_workspace_settings",
    // Whether a person's new threads start private: what was the privacy of where they started.
    "ALTER TABLE agents_user_settings DROP COLUMN home_workspace_id",
    "ALTER TABLE agents_user_settings RENAME COLUMN home_private TO default_private",
    "ALTER TABLE agents_thread_destinations DROP COLUMN workspace_id",
    // A computer in someone's own space served only their threads.
    "UPDATE agents_computers SET shared = 0 WHERE workspace_id LIKE 'personal:%'",
    "DROP INDEX agents_computers_by_workspace",
    "ALTER TABLE agents_computers DROP COLUMN workspace_id",
    "DROP INDEX agents_api_tokens_by_workspace",
    "ALTER TABLE agents_api_tokens DROP COLUMN workspace_id",
    "CREATE INDEX agents_api_tokens_by_user ON agents_api_tokens (user_id, created_at)",
    "DROP INDEX agents_mcp_grants_by_user",
    "ALTER TABLE agents_mcp_grants DROP COLUMN workspace_id",
    "CREATE INDEX agents_mcp_grants_by_user ON agents_mcp_grants (user_id)",
    "ALTER TABLE agents_mcp_codes DROP COLUMN workspace_id",
  ],
  [
    // What a person's page keeps across a reload (`users.keep`): a frame has no storage of its
    // own. Each write is numbered, rising for each person (`kept_revision`).
    `CREATE TABLE agents_kept (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY (user_id, key)
    )`,
    "ALTER TABLE agents_user_settings ADD COLUMN kept_revision INTEGER NOT NULL DEFAULT 0",
  ],
  [
    // A place to post an upload to that has been written to, kept until the place's time is
    // up: a place takes one upload, and is not written to again, deleted or not.
    `CREATE TABLE agents_used_uploads (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    )`,
  ],
];

const VERSION_KEY = "schema_version";

export async function readMeta(
  db: AppDatabase,
  key: string,
): Promise<string | undefined> {
  return (
    await db.get<{ value: string }>(
      "SELECT value FROM agents_meta WHERE key = ?",
      key,
    )
  )?.value;
}

/**
 * Bring the app tables up to date. Each migration and its version bump land in one batch.
 * `upTo` stops at an earlier version, for testing what a migration does to rows from before it.
 *
 * Several requests may ask for this at once (the first requests after a start): they take turns,
 * one after the other, on the one database. Run side by side, one that had read an older version
 * could run a migration that does not fail twice (an UPDATE) and write that older version back,
 * and the migrations after it then ran again and failed.
 *
 * Separate processes on one database still race; for them a migration that fails because
 * another ran it meanwhile is passed over, and the version only ever moves forward.
 */
export function migrateAppDatabase(
  db: AppDatabase,
  upTo = MIGRATIONS.length,
): Promise<void> {
  const next = (migrating.get(db) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => migrateNow(db, upTo));
  migrating.set(db, next);
  return next;
}

/** The migration each database is having now, which the next one waits for. */
const migrating = new WeakMap<AppDatabase, Promise<void>>();

async function migrateNow(db: AppDatabase, upTo: number): Promise<void> {
  await db.run(
    "CREATE TABLE IF NOT EXISTS agents_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  const version = async () => Number((await readMeta(db, VERSION_KEY)) ?? "0");
  const target = Math.min(upTo, MIGRATIONS.length);
  let current = await version();
  while (current < target) {
    try {
      await db.batch([
        ...MIGRATIONS[current]!.map((sql) => ({ sql })),
        {
          sql: `INSERT INTO agents_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE
                SET value = excluded.value
                WHERE CAST(agents_meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)`,
          params: [VERSION_KEY, String(current + 1)],
        },
      ]);
      current++;
    } catch (error) {
      const reached = await version();
      if (reached <= current) throw error;
      current = reached;
    }
  }
}
