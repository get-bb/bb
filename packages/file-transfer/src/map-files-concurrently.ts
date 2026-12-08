const FILE_WORK_CONCURRENCY = 16;

export async function mapFilesConcurrently<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const failures: { error: unknown; index: number }[] = [];
  await Promise.all(
    Array.from(
      { length: Math.min(FILE_WORK_CONCURRENCY, items.length) },
      async () => {
        while (failures.length === 0 && next < items.length) {
          const index = next++;
          try {
            results[index] = await work(items[index]!);
          } catch (error) {
            failures.push({ error, index });
          }
        }
      },
    ),
  );
  const [first] = failures.sort((left, right) => left.index - right.index);
  if (first !== undefined) throw first.error;
  return results;
}
