/** Ask one listener after another. The first answer that is not null or undefined wins. */
export async function dispatchSerial<T, R>(
  listeners: Iterable<T>,
  invoke: (listener: T) => R | Promise<R>,
): Promise<R | undefined> {
  for (const listener of listeners) {
    const result = await invoke(listener);
    if (result != null) return result;
  }
}
