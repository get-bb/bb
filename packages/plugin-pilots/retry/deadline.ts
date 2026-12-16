export async function withinDeadline<T>(
  deadline: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  deadline.throwIfAborted();
  let cancel: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(deadline.reason);
    deadline.addEventListener("abort", cancel, { once: true });
  });
  try {
    const result = await Promise.race([read(), stopped]);
    deadline.throwIfAborted();
    return result;
  } finally {
    if (cancel) deadline.removeEventListener("abort", cancel);
  }
}
