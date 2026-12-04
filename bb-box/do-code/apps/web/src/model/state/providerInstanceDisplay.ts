export function providerInstanceInitials(label: string): string {
  // A word of punctuation alone (a "·" separator, say) has no initial to give.
  const words = label
    .replace(/[_-]+/g, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0 && !/^\p{P}+$/u.test(word));
  if (words.length === 0) return "";
  if (words.length === 1)
    return Array.from(words[0]!).slice(0, 2).join("").toUpperCase();
  return words
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("");
}
