function words(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .normalize("NFC")
    .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
  return tokens?.filter((word) => !/^[a-z0-9]$/u.test(word)) ?? [];
}

export function rankByWords<T>(
  items: readonly T[],
  query: string,
  fields: (item: T) => { name: string; text: string },
): T[] {
  const wanted = words(query);
  if (wanted.length === 0) return [...items];
  return items
    .map((item, index) => {
      const { name: rawName, text } = fields(item);
      const name = words(rawName);
      const rest = words(text);
      let score = 0;
      for (const word of wanted) {
        if (name.includes(word)) score += 5;
        else if (name.some((part) => part.startsWith(word))) score += 3;
        if (rest.includes(word)) score += 2;
        else if (rest.some((part) => part.startsWith(word))) score += 1;
      }
      return { item, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}
