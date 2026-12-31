import type { Client, Storage } from "@get-bb/plugin";
import type { Logger } from "@get-bb/plugin/server";

const SENT_KV_KEY = "gateMembersSent";
const RETRY_MS = 30_000;

export interface GateMembers {
  readonly accountIds: readonly string[];
  readonly acceptsJoins: boolean;
}

/**
 * Tells the gate whose accounts it may let in besides the owner's. The whole
 * list goes each time, so an update that was lost is repaired by the next one.
 * A bb with one person never sends anything.
 */
export class GateMembersSync {
  private running = false;
  private again = false;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly options: {
      kv: Pick<Client<typeof Storage>["kv"], "get" | "set">;
      /** Null while this bb has no address on bb connect. */
      serverId: () => string | null;
      members: () => GateMembers;
      send: (members: GateMembers) => Promise<void>;
      log: Logger;
      retryMs?: number;
    },
  ) {}

  /** Call it when the list may have changed, and with `force` on connecting. */
  async sync({ force = false } = {}): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    clearTimeout(this.retry);
    try {
      do {
        this.again = false;
        await this.sendOnce(force);
      } while (this.again && !this.stopped);
    } catch (error) {
      this.options.log.warn(
        `could not tell bb connect who may open this bb, trying again: ${String(error)}`,
      );
      if (!this.stopped) {
        this.retry = setTimeout(
          () => void this.sync({ force }),
          this.options.retryMs ?? RETRY_MS,
        );
        this.retry.unref();
      }
    } finally {
      this.running = false;
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
  }

  private async sendOnce(force: boolean): Promise<void> {
    const serverId = this.options.serverId();
    if (serverId === null || this.stopped) return;
    const members = this.options.members();
    const isEmpty = members.accountIds.length === 0 && !members.acceptsJoins;
    const next = JSON.stringify([serverId, members]);
    const sent = await this.options.kv.get<string>(SENT_KV_KEY);
    if (sent === undefined ? isEmpty : sent === next && (isEmpty || !force))
      return;
    await this.options.send(members);
    await this.options.kv.set(SENT_KV_KEY, next);
  }
}
