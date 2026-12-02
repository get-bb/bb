import type { AgentsApi } from "@bb-next/agents/api";
import type { EventOf, TopicName } from "@bb-next/app-kit";
import { useEffect, useRef, useState } from "react";
import {
  explain,
  pageSize,
  type Agents,
  type Message,
  type Thread,
  type ThreadEvent,
} from "./api.ts";

const byRecent = (a: Thread, b: Thread) =>
  b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);

function follow<T extends TopicName<AgentsApi>>(
  api: Agents,
  topic: T,
  key: string | undefined,
  apply: (event: EventOf<AgentsApi, T>) => void,
  read: (reset: boolean) => void,
  failed: (error: unknown) => void,
) {
  let active = true;
  let stop: (() => void) | undefined;
  const subscribe = (reset: boolean) => {
    if (!active) return;
    // app-kit signals onGone *before* its replacement subscribe is acknowledged. Ask for the
    // same topic again so the recovery read begins after a fresh subscription is in place.
    void api
      .subscribe(
        topic,
        key,
        (event) => {
          if (active) apply(event);
        },
        { onGone: () => subscribe(true) },
      )
      .then(
        (unsubscribe) => {
          if (!active) return unsubscribe();
          stop?.();
          stop = unsubscribe;
          read(reset);
        },
        (error: unknown) => {
          if (active) failed(error);
        },
      );
  };
  subscribe(false);
  return () => {
    active = false;
    stop?.();
  };
}

export function useThreads(api: Agents) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [ready, setReady] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  const moreRef = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    let cursor: string | undefined;
    let reading = false;
    let resetQueued = false;
    let resetting = true;
    const byId = new Map<string, Thread>();
    const dirty = new Set<string>();
    const fetching = new Set<string>();
    const show = () => setThreads([...byId.values()].sort(byRecent));
    const failed = (failure: unknown) => {
      if (active) setError(explain(failure, "Couldn’t read the threads."));
    };

    const update = async (id: string) => {
      dirty.add(id);
      if (resetting || fetching.has(id)) return;
      fetching.add(id);
      try {
        while (active && !resetting && dirty.delete(id)) {
          const thread = await api.call("threads.get", { thread: id });
          if (!active) return;
          if (resetting) dirty.add(id);
          else {
            byId.set(id, thread);
            show();
          }
        }
      } catch (failure) {
        failed(failure);
      } finally {
        fetching.delete(id);
      }
    };

    const read = async (reset: boolean) => {
      if (!active) return;
      if (reading) {
        resetQueued ||= reset;
        return;
      }
      reading = true;
      if (reset) resetting = true;
      const before = reset ? undefined : cursor;
      setLoading(true);
      setError("");
      try {
        const page = await api.call("threads.list", { before, limit: pageSize });
        if (!active) return;
        if (reset) byId.clear();
        // A header read might have already brought one of these rows up to date.
        for (const thread of page.threads) if (!byId.has(thread.id)) byId.set(thread.id, thread);
        cursor = page.next;
        setMore(cursor !== undefined);
        show();
        setReady(true);
      } catch (failure) {
        failed(failure);
      } finally {
        reading = false;
        resetting = false;
        if (active) {
          setLoading(false);
          if (resetQueued) {
            resetQueued = false;
            void read(true);
          } else for (const id of dirty) void update(id);
        }
      }
    };

    moreRef.current = () => {
      if (cursor !== undefined) void read(false);
    };
    const stop = follow(
      api,
      "threads",
      undefined,
      (event) => {
        if (event.type === "changed") void update(event.thread);
      },
      () => void read(true),
      failed,
    );
    return () => {
      active = false;
      stop();
    };
  }, [api, attempt]);

  return {
    threads,
    ready,
    more,
    error,
    loading,
    loadMore: () => moreRef.current(),
    retry: () => retry((n) => n + 1),
  };
}

type ThreadView = {
  header?: Thread;
  messages: Message[];
  ready: boolean;
  older: boolean;
  paging: boolean;
  error: string;
  pageError: string;
};

export function useThread(api: Agents, id: string, liveHeader?: Thread) {
  const [view, setView] = useState<ThreadView>({
    messages: [],
    ready: false,
    older: false,
    paging: false,
    error: "",
    pageError: "",
  });
  const [attempt, retry] = useState(0);
  const olderRef = useRef<(beforePrepend: () => void) => void>(() => {});
  const repairRef = useRef<(seqs: number[]) => void>(() => {});
  const idleCheck = useRef<{ header?: Thread; checked: Set<string> }>({ checked: new Set() });

  useEffect(() => {
    let active = true;
    let first: number | undefined;
    let loading: "initial" | "refresh" | "older" | undefined = "initial";
    let resetQueued = false;
    let older = false;
    let buffered: ThreadEvent[] = [];
    const messages = new Map<string, Message>();
    const repairs = new Set<number>();
    const missing = new Set<string>();
    let repairTail = false;
    const show = () => {
      const ordered = [...messages.values()].sort((a, b) => a.seq - b.seq);
      setView((previous) => ({ ...previous, messages: ordered, older }));
    };
    const merge = (message: Message, authoritative = false) => {
      const current = messages.get(message.id);
      if (
        current === undefined ||
        message.rev > current.rev ||
        (authoritative && message.rev === current.rev)
      ) {
        messages.set(message.id, message);
      }
    };
    const apply = (event: ThreadEvent) => {
      if (event.type === "message") {
        const { message } = event;
        const current = messages.get(message.id);
        if (current !== undefined && current.rev > message.rev) return;
        if (current === undefined && first !== undefined && message.seq < first) return;
        if (event.cut) repairs.add(message.seq);
        else merge(message);
      } else if (event.type === "text") {
        const current = messages.get(event.id);
        if (current === undefined) {
          // A delta doesn't tell us its seq. Try one tail read; a very old writing reply
          // may be outside the loaded pages, and isn't worth reading the whole thread for.
          if (!missing.has(event.id)) {
            missing.add(event.id);
            repairTail = true;
          }
        } else if (event.rev === current.rev + 1) {
          merge({ ...current, rev: event.rev, text: current.text + event.text });
        } else if (event.rev > current.rev + 1) repairs.add(current.seq);
      }
    };
    const list = (before?: number, limit = pageSize) =>
      api.call("messages.list", { thread: id, before, limit });
    const failed = (failure: unknown) => {
      if (active)
        setView((previous) => ({
          ...previous,
          error: explain(failure, "Couldn’t read this thread."),
        }));
    };

    // A complete snapshot wins over deltas at the same revision. While it is in flight,
    // buffer events (including newer deltas) and replay them over its result in order.
    const flush = () => {
      const events = buffered;
      buffered = [];
      for (const event of events) apply(event);
      show();
      if (resetQueued) {
        resetQueued = false;
        void snapshot(true);
      } else void repair();
    };

    const repair = async () => {
      if (!active || loading !== undefined || (!repairTail && repairs.size === 0)) return;
      loading = "refresh";
      const seqs = [...repairs];
      const tail = repairTail;
      repairs.clear();
      repairTail = false;
      try {
        const pages = await Promise.all([
          ...seqs.map((seq) => list(seq + 1, 1)),
          ...(tail ? [list()] : []),
        ]);
        if (!active) return;
        // Tail recovery can cover messages we haven't received yet, but must not introduce
        // a gap in the loaded range. Replace it when the two ranges don't meet.
        const last = Math.max(0, ...Array.from(messages.values(), (message) => message.seq));
        const tailFirst = tail ? pages.at(-1)?.messages[0]?.seq : undefined;
        if (last > 0 && tailFirst !== undefined && tailFirst > last + 1) {
          messages.clear();
          first = tailFirst;
          older = first > 1;
          for (const message of pages.at(-1)!.messages) merge(message, true);
        } else {
          for (const page of pages) for (const message of page.messages) merge(message, true);
        }
      } catch (failure) {
        failed(failure);
      } finally {
        loading = undefined;
        if (active) flush();
      }
    };

    repairRef.current = (seqs) => {
      for (const seq of seqs) repairs.add(seq);
      void repair();
    };

    const snapshot = async (reset = false) => {
      if (!active) return;
      if (loading !== undefined && loading !== "initial") {
        resetQueued ||= reset;
        return;
      }
      loading = "refresh";
      try {
        const [header, page] = await Promise.all([api.call("threads.get", { thread: id }), list()]);
        if (!active) return;
        messages.clear();
        missing.clear();
        for (const message of page.messages) merge(message, true);
        first = page.messages[0]?.seq;
        older = first !== undefined && first > 1;
        setView((previous) => ({ ...previous, header, error: "", ready: true, pageError: "" }));
      } catch (failure) {
        failed(failure);
      } finally {
        loading = undefined;
        if (active) flush();
      }
    };

    olderRef.current = async (beforePrepend) => {
      if (!active || loading !== undefined || !older || first === undefined) return;
      loading = "older";
      setView((previous) => ({ ...previous, paging: true, pageError: "" }));
      try {
        const page = await list(first);
        if (!active) return;
        beforePrepend();
        for (const message of page.messages) merge(message, true);
        first = page.messages[0]?.seq ?? first;
        older = page.messages.length > 0 && first > 1;
      } catch (failure) {
        if (active)
          setView((previous) => ({
            ...previous,
            pageError: explain(failure, "Couldn’t load older messages."),
          }));
      } finally {
        loading = undefined;
        if (active) {
          setView((previous) => ({ ...previous, paging: false }));
          flush();
        }
      }
    };

    setView((previous) => ({ ...previous, error: "" }));
    const stop = follow(
      api,
      "thread",
      id,
      (event) => {
        if (loading !== undefined) buffered.push(event);
        else {
          apply(event);
          show();
          void repair();
        }
      },
      (reset) => void snapshot(reset),
      failed,
    );
    return () => {
      active = false;
      stop();
    };
  }, [api, id, attempt]);

  const header = liveHeader ?? view.header;
  useEffect(() => {
    // Headers and transcript events travel on different topics. Even if a final event
    // never arrived, an idle header tells us to check any writing row that remains.
    if (idleCheck.current.header !== header) idleCheck.current = { header, checked: new Set() };
    if (header?.state !== "idle") return;
    const unfinished = view.messages.filter(
      (message) => message.state === "writing" && !idleCheck.current.checked.has(message.id),
    );
    if (!unfinished.length) return;
    for (const message of unfinished) idleCheck.current.checked.add(message.id);
    repairRef.current(unfinished.map((message) => message.seq));
  }, [header, view.messages]);

  return {
    ...view,
    retry: () => retry((n) => n + 1),
    loadOlder: (anchor: () => void) => olderRef.current(anchor),
  };
}
