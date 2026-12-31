import { MAX_INLINE_OUTPUT_CHARS, type DbConnection } from "@bb/db";
import { readFinishedCallOutputs } from "./finished-call-output.js";

const MAX_KEPT_OUTPUT_CHARS = 2 * 1024 * 1024;

export class FollowedOutputs {
  private readonly outputs = new Map<number, string>();
  private keptChars = 0;

  constructor(
    private readonly db: DbConnection,
    private readonly threadId: string,
  ) {}

  read(sequences: readonly number[]): ReadonlyMap<number, string> {
    const found = new Map<number, string>();
    const missing: number[] = [];
    for (const sequence of sequences) {
      const output = this.outputs.get(sequence);
      if (output === undefined) {
        missing.push(sequence);
      } else {
        this.outputs.delete(sequence);
        this.outputs.set(sequence, output);
        found.set(sequence, output);
      }
    }
    for (const [sequence, output] of readFinishedCallOutputs(this.db, {
      maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
      sequences: missing,
      threadId: this.threadId,
    })) {
      found.set(sequence, output);
      this.outputs.set(sequence, output);
      this.keptChars += output.length;
    }
    for (const [sequence, output] of this.outputs) {
      if (this.keptChars <= MAX_KEPT_OUTPUT_CHARS) break;
      this.outputs.delete(sequence);
      this.keptChars -= output.length;
    }
    return found;
  }
}
