import type { Observable } from "../client.js";

/** What `useObserve` returns for a value of bb or of a plugin. */
export type Snapshot<T> =
  | {
      readonly status: "loading";
      readonly data?: undefined;
      readonly error?: undefined;
    }
  | {
      readonly status: "notFound";
      readonly data?: undefined;
      readonly error?: undefined;
    }
  | { readonly status: "ready"; readonly data: T; readonly error?: undefined }
  | {
      readonly status: "error";
      readonly error: Error;
      /** The last value that was read. */
      readonly data?: T;
    };

type Status = Snapshot<unknown>["status"];
/** A snapshot of the old API: null while there is no value, and an error without its reason. */
interface OldSnapshot {
  readonly status: Status;
  readonly error?: unknown;
  readonly errorMessage?: string;
}
const waiting = { status: "loading" } as const;
const missing = { status: "notFound" } as const;
const made = new WeakMap<object, Snapshot<never>>();

/** The same old snapshot always gives the same new one, so a view only draws again for a change. */
export function snapshotOf<T>(old: OldSnapshot, field: string): Snapshot<T> {
  if (old.status === "loading") return waiting;
  if (old.status === "notFound") return missing;
  let snapshot = made.get(old) as Snapshot<T> | undefined;
  if (!snapshot) {
    snapshot =
      old.status === "ready"
        ? { status: "ready", data: Reflect.get(old, field) as T }
        : {
            status: "error",
            error:
              old.error instanceof Error
                ? old.error
                : new Error(old.errorMessage ?? "bb could not read this"),
          };
    made.set(old, snapshot as Snapshot<never>);
  }
  return snapshot;
}

const followed = new WeakMap<object, Observable<Snapshot<never>>>();
export function follow<T>(
  source: Observable<OldSnapshot>,
  field = "data",
): Observable<Snapshot<T>> {
  let next = followed.get(source) as Observable<Snapshot<T>> | undefined;
  if (!next) {
    next = {
      getSnapshot: () => snapshotOf<T>(source.getSnapshot(), field),
      subscribe: (listener) => source.subscribe(listener),
    };
    followed.set(source, next as Observable<Snapshot<never>>);
  }
  return next;
}

type Observe = (...args: never[]) => Observable<OldSnapshot>;
/** `product` with `observe` in the one shape. Its other members stay as they are. */
export function observed<T extends object>(product: T, field?: string): T {
  const observe: unknown = Reflect.get(product, "observe");
  if (typeof observe !== "function") return product;
  return {
    ...product,
    observe: (...args: never[]) => follow((observe as Observe)(...args), field),
  };
}
