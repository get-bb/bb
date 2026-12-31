import { createHash } from "node:crypto";
import { z } from "zod";
import { ApiError } from "../errors.js";

const batchIdSchema = z.string().uuid();
interface Receipt {
  fingerprint: string;
  result: Promise<string>;
  expires: number;
}

export class EventReceipts {
  private readonly entries = new Map<string, Receipt>();

  run(
    hostId: string,
    id: string,
    groups: unknown,
    store: () => Promise<string>,
  ): Promise<string> {
    if (!batchIdSchema.safeParse(id).success)
      throw new ApiError(400, "invalid_request", "Invalid event batch id");
    const key = hostId + ":" + id;
    const now = performance.now();
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(groups))
      .digest("hex");
    const found = this.entries.get(key);
    if (found && found.expires > now) {
      if (found.fingerprint !== fingerprint)
        throw new ApiError(409, "invalid_request", "Event batch id reused");
      return found.result;
    }
    if (this.entries.size >= 2048) {
      for (const [oldKey, entry] of this.entries) {
        if (entry.expires <= now) {
          this.entries.delete(oldKey);
        }
      }
      if (this.entries.size >= 2048)
        throw new ApiError(503, "busy", "Event receipt capacity reached", {
          retryable: true,
        });
    }
    const result = store();
    const entry = { fingerprint, result, expires: Infinity };
    this.entries.set(key, entry);
    void result.then(
      () => {
        entry.expires = performance.now() + 60_000;
      },
      () => {
        this.entries.delete(key);
      },
    );
    return result;
  }
}
