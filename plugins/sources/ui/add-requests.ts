import type { ThreadSource } from "../contract";

export type AddRequest = {
  threadId: string;
  target: string;
  title: string | null;
  hostId: string | null;
  pinned: boolean;
};

export type AddHandler = (request: AddRequest) => Promise<ThreadSource>;

const handlers = new Map<string, readonly AddHandler[]>();

export function handleAddRequests(
  threadId: string,
  handler: AddHandler,
): () => void {
  handlers.set(threadId, [...(handlers.get(threadId) ?? []), handler]);
  return () => {
    const rest = (handlers.get(threadId) ?? []).filter(
      (other) => other !== handler,
    );
    if (rest.length === 0) handlers.delete(threadId);
    else handlers.set(threadId, rest);
  };
}

export function requestAdd(
  request: AddRequest,
  fallback: AddHandler,
): Promise<ThreadSource> {
  const handler = handlers.get(request.threadId)?.[0] ?? fallback;
  return handler(request);
}
