import { within } from "@bb-box/agents-runtime";
import type { DocDef, DocHandle } from "@bb-box/agents-plugin";
import type { ActorStub } from "@bb-box/agents-runtime";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  defineDoc,
  type Harness,
  type JsonObject,
  type SessionDocToken,
} from "@earendil-works/pi-durable";

import { checkpointDocument } from "./document-checkpoints.ts";

const context = BACKGROUND_CONTEXT;

/** How often every document of one actor has been changed, by kind. For changes made from afar. */
const RevisionsDoc = defineDoc<{ revs: Record<string, number> }>({
  kind: "agents.revisions",
  version: 1,
  scope: "session",
  initial: () => ({ revs: {} }),
  checkpointWhen: checkpointDocument,
});

export type StoredDoc = { value: JsonObject | null; rev: number };

/**
 * The documents of one actor, kept in its pi-durable session beside whatever else it commits.
 * A plugin's document is the same kind of thing whether a thread or a store holds it.
 */
export class DocStore {
  readonly #harness: () => Promise<Harness>;
  readonly #tokens = new Map<string, SessionDocToken<JsonObject>>();

  constructor(harness: () => Promise<Harness>) {
    this.#harness = harness;
  }

  #token(
    kind: string,
    version: number,
    initial: () => JsonObject,
  ): SessionDocToken<JsonObject> {
    let token = this.#tokens.get(kind);
    if (token === undefined) {
      token = defineDoc<JsonObject>({
        kind,
        version,
        scope: "session",
        initial,
        checkpointWhen: checkpointDocument,
      });
      this.#tokens.set(kind, token);
    }
    return token;
  }

  /** A handle on a document held here. */
  handle<T extends JsonObject>(def: DocDef<T>): DocHandle<T> {
    const token = this.#token(
      def.kind,
      def.version,
      def.initial,
    ) as unknown as SessionDocToken<T>;
    return {
      get: async () =>
        (await (await this.#harness()).snapshot(token, context)) ??
        Object.freeze(def.initial()),
      update: async (change) =>
        (await this.#harness()).commit(async (tx) => {
          const result = change((await tx.doc(token)) as T);
          const revisions = await tx.doc(RevisionsDoc);
          revisions.revs[def.kind] = (revisions.revs[def.kind] ?? 0) + 1;
          return result;
        }, context),
      watch: (listener) => this.watch(def, listener),
    };
  }

  /** Call `listener` after every change to a document held here. Resolves with how to stop. */
  async watch<T extends JsonObject>(
    def: DocDef<T>,
    listener: () => void,
  ): Promise<() => void> {
    const token = this.#token(def.kind, def.version, def.initial);
    const harness = await this.#harness();
    // A document can only be watched once it exists.
    if ((await harness.snapshot(token, context)) === undefined) {
      await harness.commit(async (tx) => void (await tx.doc(token)), context);
    }
    const watch = await harness.watchDoc(token, context);
    watch?.start(async () => listener());
    return () => void watch?.stop();
  }

  /** A document as another actor reads it: its value and how often it has changed. */
  async read(kind: string): Promise<StoredDoc> {
    const harness = await this.#harness();
    const token = this.#token(kind, 1, () => ({}));
    const value = await harness.snapshot(token, context);
    const revisions = await harness.snapshot(RevisionsDoc, context);
    return {
      value: value === undefined ? null : (value as JsonObject),
      rev: revisions?.revs[kind] ?? 0,
    };
  }

  /**
   * Replace a document from afar, if it has not changed since `expected`. Resolves false when it
   * has, and the sender tries again from what is there now.
   */
  async write(
    kind: string,
    expected: number,
    value: JsonObject,
  ): Promise<boolean> {
    const harness = await this.#harness();
    const token = this.#token(kind, 1, () => ({}));
    return harness.commit(async (tx) => {
      const revisions = await tx.doc(RevisionsDoc);
      if ((revisions.revs[kind] ?? 0) !== expected) return false;
      const doc = await tx.doc(token);
      for (const key of Object.keys(doc)) delete doc[key];
      Object.assign(doc, value);
      revisions.revs[kind] = expected + 1;
      return true;
    }, context);
  }
}

const MAX_TRIES = 8;

/**
 * A handle on a document another actor holds. A change is made to a copy and sent back, and made
 * again from the newer value if the document moved on in between.
 */
/** How long another actor is waited for to answer with a document. */
const REMOTE_DOC_WAIT_MS = 15_000;

export function remoteDoc<T extends JsonObject>(
  stub: () => ActorStub,
  def: DocDef<T>,
  waitMs = REMOTE_DOC_WAIT_MS,
): DocHandle<T> {
  const path = `http://actor/docs/${encodeURIComponent(def.kind)}`;
  // Read with a limit: a thread asks the server's store for its plugins as it opens and for its tool
  // rules before each tool, and an answer that never came would hold all of that for good.
  const read = (): Promise<{ value: T; rev: number }> =>
    within(
      waitMs,
      `The document ${def.kind} was not answered within ${Math.round(waitMs / 1000)} s.`,
      async (signal) => {
        const response = await stub().fetch(new Request(path, { signal }));
        if (!response.ok)
          throw new Error(`The document ${def.kind} could not be read`);
        const { value, rev } = (await response.json()) as StoredDoc;
        return { value: (value as T | null) ?? def.initial(), rev };
      },
    );
  return {
    get: async () => (await read()).value,
    async update(change) {
      for (let tries = 0; tries < MAX_TRIES; tries++) {
        const { value, rev } = await read();
        const result = change(value);
        const response = await stub().fetch(
          new Request(path, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ expected: rev, value }),
          }),
        );
        if (response.ok) {
          await response.arrayBuffer().catch(() => undefined);
          return result;
        }
        await response.arrayBuffer().catch(() => undefined);
        if (response.status !== 409)
          throw new Error(`The document ${def.kind} could not be changed`);
      }
      throw new Error(
        `The document ${def.kind} kept changing while it was being changed`,
      );
    },
  };
}

/** Answer another actor's reads and writes of the documents held here. */
export async function serveDocs(
  store: DocStore,
  request: Request,
  kind: string,
): Promise<Response> {
  if (request.method === "GET") return Response.json(await store.read(kind));
  if (request.method === "PUT") {
    const { expected, value } = (await request.json()) as {
      expected?: number;
      value?: JsonObject;
    };
    if (
      typeof expected !== "number" ||
      typeof value !== "object" ||
      value === null
    ) {
      return Response.json(
        { error: "expected and value are required" },
        { status: 400 },
      );
    }
    const written = await store.write(kind, expected, value);
    return written
      ? Response.json({ ok: true })
      : Response.json({ error: "The document has changed" }, { status: 409 });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}
