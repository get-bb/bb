import {
  eventLoopTurnIsSpent,
  nextEventLoopTurn,
} from "../system/event-loop-turn.js";

interface PendingCleanup {
  hostId: string | null;
  run(): Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

interface CleanupQueue {
  active: number;
  hosts: Set<string | null>;
  pending: PendingCleanup[];
  waitingForTurn: boolean;
}

const queues = new WeakMap<object, CleanupQueue>();
const MAX_ACTIVE_CLEANUPS = 4;

function drain(queue: CleanupQueue): void {
  if (queue.waitingForTurn) return;
  while (queue.pending.length > 0 && queue.active < MAX_ACTIVE_CLEANUPS) {
    if (eventLoopTurnIsSpent()) {
      queue.waitingForTurn = true;
      void nextEventLoopTurn().then(() => {
        queue.waitingForTurn = false;
        drain(queue);
      });
      return;
    }
    const index = queue.pending.findIndex(
      (task) => !queue.hosts.has(task.hostId),
    );
    if (index < 0) return;
    const task = queue.pending.splice(index, 1)[0];
    if (task === undefined) return;
    queue.active += 1;
    queue.hosts.add(task.hostId);
    void Promise.resolve()
      .then(task.run)
      .then(task.resolve, task.reject)
      .finally(() => {
        queue.active -= 1;
        queue.hosts.delete(task.hostId);
        drain(queue);
      });
  }
}

export function withEnvironmentCleanupSlot(
  db: object,
  hostId: string | null,
  run: () => Promise<void>,
): Promise<void> {
  let queue = queues.get(db);
  if (queue === undefined) {
    queue = {
      active: 0,
      hosts: new Set(),
      pending: [],
      waitingForTurn: false,
    };
    queues.set(db, queue);
  }
  return new Promise<void>((resolve, reject) => {
    queue.pending.push({ hostId, run, resolve, reject });
    drain(queue);
  });
}
