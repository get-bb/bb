import { selectedSkillMentions } from "@get-bb/plugin/provider-bridge";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  mimeTypeFromExtension,
  type PromptInput,
} from "@get-bb/plugin/provider-bridge";
import type { ImageContent } from "@earendil-works/pi-ai";

interface ExtractedPiPromptInput {
  text: string;
  images: ImageContent[];
}

interface SelectedPiSkill {
  chunkIndex: number;
  end: number;
  name: string;
  start: number;
}

export function extractPiPromptInput(
  input: PromptInput[],
): ExtractedPiPromptInput | null {
  const chunks: string[] = [];
  const images: ImageContent[] = [];
  const skills: SelectedPiSkill[] = [];
  const refersToAttachments = input.some(
    (item) =>
      item.type === "text" &&
      item.mentions.some(({ resource }) => resource.kind === "attachment"),
  );
  for (const item of input) {
    if (item.type === "text") {
      const chunkIndex = chunks.push(item.text) - 1;
      for (const mention of selectedSkillMentions(item)) {
        skills.push({
          chunkIndex,
          end: mention.end,
          name: mention.resource.name,
          start: mention.start,
        });
      }
    } else if (item.type === "localImage") {
      try {
        const data = readFileSync(item.path).toString("base64");
        images.push({
          type: "image",
          data,
          mimeType: mimeTypeFromExtension(item.path),
        });
        if (refersToAttachments)
          chunks.push(
            `[Attached image ${images.length}: ${basename(item.path)}]`,
          );
      } catch {
        chunks.push(`[Attached image: ${item.path}]`);
      }
    } else if (item.type === "image") {
      chunks.push(`[Attached image: ${item.url}]`);
    } else if (item.type === "localFile") {
      chunks.push(
        item.name
          ? `[Attached file "${item.name}": ${item.path}]`
          : `[Attached file: ${item.path}]`,
      );
    }
  }
  const [skill] = skills;
  if (skills.length === 1 && skill) {
    const chunk = chunks[skill.chunkIndex];
    if (chunk !== undefined) {
      chunks[skill.chunkIndex] =
        `${chunk.slice(0, skill.start)}${chunk.slice(skill.end)}`;
      const argumentsText = chunks.join("\n");
      const separator = argumentsText.startsWith(" ") ? "" : " ";
      return {
        text: `/skill:${skill.name}${argumentsText ? `${separator}${argumentsText}` : ""}`,
        images,
      };
    }
  }
  const text = chunks.length > 0 ? chunks.join("\n") : null;
  if (!text && images.length === 0) return null;
  return { text: text ?? "", images };
}
