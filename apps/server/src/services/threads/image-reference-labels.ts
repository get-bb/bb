import type { PromptInput } from "@bb/domain";

export function labelReferencedImages(input: PromptInput[]): PromptInput[] {
  const labels = new Map<string, string>();
  for (const item of input) {
    if (item.type !== "text") continue;
    for (const { resource } of item.mentions) {
      if (resource.kind === "attachment")
        labels.set(resource.path, resource.label);
    }
  }
  if (labels.size === 0) return input;
  return input.flatMap((item, index) => {
    const label =
      item.type === "localImage" ? labels.get(item.path) : undefined;
    if (item.type !== "localImage" || label === undefined) return [item];
    const fileName = item.path.slice(
      Math.max(item.path.lastIndexOf("/"), item.path.lastIndexOf("\\")) + 1,
    );
    const text = `[${label}: ${fileName}]`;
    const previous = input[index - 1];
    if (
      previous?.type === "text" &&
      previous.visibility === "agent-only" &&
      previous.text === text
    )
      return [item];
    return [
      { type: "text", text, mentions: [], visibility: "agent-only" },
      item,
    ];
  });
}
