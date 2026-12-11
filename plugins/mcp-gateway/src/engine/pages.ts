import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/client";
import { createHmac, timingSafeEqual } from "node:crypto";

const MAC_BYTES = 12;

export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export interface Pager {
  page<T>(
    list: string,
    items: readonly T[],
    cursor: string | undefined,
  ): Page<T>;
}

export function invalidCursor(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "Invalid cursor: it names no page of this list",
  );
}

export function createPager(
  key: Buffer,
  sizes: (list: string) => number,
): Pager {
  const mac = (list: string, offset: number): Buffer =>
    createHmac("sha256", key)
      .update(list + "\n" + String(offset))
      .digest()
      .subarray(0, MAC_BYTES);
  const encode = (list: string, offset: number): string =>
    String(offset) + "." + mac(list, offset).toString("base64url");
  const decode = (list: string, cursor: string): number => {
    const at = cursor.indexOf(".");
    const offset = Number(cursor.slice(0, at));
    if (at <= 0 || !Number.isSafeInteger(offset) || offset <= 0)
      throw invalidCursor();
    const given = Buffer.from(cursor.slice(at + 1));
    const expected = Buffer.from(mac(list, offset).toString("base64url"));
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      throw invalidCursor();
    return offset;
  };
  return {
    page(list, items, cursor) {
      const size = Math.max(1, sizes(list));
      const start = cursor === undefined ? 0 : decode(list, cursor);
      const end = start + size;
      return {
        items: items.slice(start, end),
        ...(end < items.length ? { nextCursor: encode(list, end) } : {}),
      };
    },
  };
}
