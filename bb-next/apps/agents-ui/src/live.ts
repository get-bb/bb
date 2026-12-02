import type { AgentsApi } from "@bb-next/agents/api";
import type { EventOf, TopicName } from "@bb-next/app-kit";
import { BbError, type ConnectionState } from "@bb-next/app-kit/frontend";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  explain,
  isUnavailable,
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
  refused: () => void,
) {
  let active = true;
  let stop: (() => void) | undefined;
  void api
    .subscribe(
      topic,
      key,
      (event) => {
        if (active) apply(event);
      },
      {
        onGone: () => {
          if (active) read(true);
        },
        onRefused: () => {
          if (active) refused();
        },
      },
    )
    .then(
      (unsubscribe) => {
        if (!active) return unsubscribe();
        stop = unsubscribe;
        read(false);
      },
      (error: unknown) => {
        if (active) failed(error);
      },
    );
  return () => {
    active = false;
    stop?.();
  };
}

// A query can fail before the event connection notices a restart, or just as it comes
// back. Keep the current rows and retry only the read once the connection is live again.
function useReadRecovery(connection: ConnectionState) {
  const [attempt, setAttempt] = useState(0);
  const [outage, setOutage] = useState<{ recover: () => void }>();
  const [refused, setRefused] = useState(false);
  const recovered = useCallback(() => setOutage(undefined), []);
  const retry = useCallback(() => {
    setRefused(false);
    setAttempt((n) => n + 1);
  }, []);
  const unavailableRead = useCallback((error: unknown, recover: () => void) => {
    if (!isUnavailable(error)) return false;
    setOutage({ recover });
    return true;
  }, []);
  const onRefused = useCallback(() => {
    recovered();
    setRefused(true);
  }, [recovered]);
  useEffect(() => {
    if (!outage || refused || connection !== "live") return;
    const timer = setTimeout(outage.recover, 1000);
    return () => clearTimeout(timer);
  }, [connection, outage, refused]);
  return {
    attempt,
    retry,
    refused,
    onRefused,
    unavailableRead,
    recovered,
    unavailable: !!outage && !refused,
  };
}

export function useThreads(api: Agents, connection: ConnectionState) {
  const { attempt, retry, refused, onRefused, unavailableRead, recovered, unavailable } =
    useReadRecovery(connection);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [ready, setReady] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const moreRef = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    let cursor: string | undefined;
    let reading = false;
    let resetQueued = false;
    let resetting = true;
    let resetGeneration = 0;
    const byId = new Map<string, Thread>();
    const dirty = new Set<string>();
    const fetching = new Set<string>();
    const show = () => setThreads([...byId.values()].sort(byRecent));
    const failed = (failure: unknown, recover: () => void = () => void read(true)) => {
      if (!active || unavailableRead(failure, recover)) return;
      recovered();
      setError(explain(failure, "Couldn’t read the threads."));
    };

    const update = async (id: string) => {
      dirty.add(id);
      if (resetting || fetching.has(id)) return;
      fetching.add(id);
      try {
        while (active && !resetting && dirty.delete(id)) {
          const requestedAt = resetGeneration;
          const answer = await api.call("threads.get", { thread: id }).then(
            (thread) => ({ thread }),
            (failure: unknown) => ({ failure }),
          );
          if (!active) return;
          // A reset may already have finished while this request was in flight.
          // Ignore its answer and reread after the latest list snapshot.
          if (requestedAt !== resetGeneration) dirty.add(id);
          else if ("thread" in answer) {
            byId.set(id, answer.thread);
            show();
          } else {
            failed(answer.failure);
            return;
          }
        }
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
      if (reset) {
        resetting = true;
        resetGeneration++;
      }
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
        if (before === undefined) recovered();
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
      (failure) => failed(failure, retry),
      onRefused,
    );
    return () => {
      active = false;
      stop();
    };
  }, [api, attempt, onRefused, recovered, retry, unavailableRead]);

  return {
    threads,
    ready,
    more,
    error,
    loading,
    loadMore: () => moreRef.current(),
    refused,
    unavailable,
    retry,
  };
}

type ThreadView = {
  header?: Thread;
  messages: Message[];
  ready: boolean;
  older: boolean;
  paging: boolean;
  error: string;
  notFound?: boolean;
  pageError: string;
};

export function useThread(
  api: Agents,
  id: string,
  connection: ConnectionState,
  liveHeader: Thread | undefined,
  keepPlace: () => void,
) {
  const { attempt, retry, refused, onRefused, unavailableRead, recovered, unavailable } =
    useReadRecovery(connection);
  const [view, setView] = useState<ThreadView>({
    messages: [],
    ready: false,
    older: false,
    paging: false,
    error: "",
    pageError: "",
  });
  const history = useRef(new Map<string, Message>());
  const pageRef = useRef<(gap?: { before: number; after: number }) => void>(() => {});
  const repairRef = useRef<(seqs: number[]) => void>(() => {});
  const idleCheck = useRef<{ header?: Thread; checked: Set<string> }>({ checked: new Set() });

  useEffect(() => {
    let active = true;
    const messages = history.current;
    let first: number | undefined;
    for (const row of messages.values()) first = Math.min(first ?? row.seq, row.seq);
    let loading: "initial" | "refresh" | "older" | undefined = "initial";
    let resetQueued = false;
    let older = first !== undefined && first > 1;
    let buffered: ThreadEvent[] = [];
    const repairs = new Set<number>();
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
          if (event.seq >= (first ?? 1)) repairs.add(event.seq);
        } else if (event.rev === current.rev + 1) {
          merge({ ...current, rev: event.rev, text: current.text + event.text });
        } else if (event.rev > current.rev + 1) repairs.add(event.seq);
      }
    };
    const list = (before?: number, limit = pageSize) =>
      api.call("messages.list", { thread: id, before, limit });
    const failed = (failure: unknown, recover: () => void = () => void snapshot(true)) => {
      if (!active || unavailableRead(failure, recover)) return;
      recovered();
      setView((previous) => ({
        ...previous,
        error: explain(failure, "Couldn’t read this thread."),
        notFound: failure instanceof BbError && failure.name === "UnknownThread",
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
      if (!active || loading !== undefined || repairs.size === 0) return;
      const seqs = [...repairs].filter((seq) => seq >= (first ?? 1));
      repairs.clear();
      if (seqs.length === 0) return;
      loading = "refresh";
      try {
        const rows = await Promise.all(
          seqs.map(async (seq) => {
            const {
              messages: [message],
            } = await list(seq + 1, 1);
            return message?.seq === seq ? message : undefined;
          }),
        );
        if (!active) return;
        for (const message of rows) if (message) merge(message, true);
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
        keepPlace();
        // The snapshot is authoritative for its own range, not the pages the reader
        // already loaded. A large jump leaves a gap that can be paged when reached.
        const from = page.messages[0]?.seq;
        for (const [id, message] of messages) {
          if (from === undefined || message.seq >= from) messages.delete(id);
        }
        for (const message of page.messages) merge(message, true);
        first = from === undefined ? undefined : Math.min(first ?? from, from);
        older = first !== undefined && first > 1;
        setView((previous) => ({
          ...previous,
          header,
          error: "",
          notFound: false,
          ready: true,
          pageError: "",
        }));
        recovered();
      } catch (failure) {
        failed(failure);
      } finally {
        loading = undefined;
        if (active) flush();
      }
    };

    pageRef.current = async (gap) => {
      const before = gap?.before ?? (older ? first : undefined);
      if (!active || loading !== undefined || before === undefined) return;
      loading = "older";
      setView((previous) => ({ ...previous, paging: true, pageError: "" }));
      try {
        const limit = gap ? Math.min(pageSize, gap.before - gap.after - 1) : pageSize;
        const page = await list(before, limit);
        if (!active) return;
        keepPlace();
        for (const message of page.messages) merge(message, true);
        if (!gap) {
          first = page.messages[0]?.seq ?? before;
          older = page.messages.length > 0 && first > 1;
        }
      } catch (failure) {
        if (active && !unavailableRead(failure, () => void snapshot(true))) {
          recovered();
          setView((previous) => ({
            ...previous,
            pageError: explain(failure, "Couldn’t load older messages."),
          }));
        }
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
      (failure) => failed(failure, retry),
      onRefused,
    );
    return () => {
      active = false;
      stop();
    };
  }, [api, id, attempt, keepPlace, onRefused, recovered, retry, unavailableRead]);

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
    refused,
    unavailable,
    retry,
    loadPage: (gap?: { before: number; after: number }) => {
      if (!unavailable) pageRef.current(gap);
    },
  };
}
