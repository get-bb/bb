import {
  MENTION_SOURCE,
  MESSAGE_SEQUENCE_SOURCE,
  PROJECT_ID_SOURCE,
  SECTION_ID_SOURCE,
} from "./mentions.js";

export const THREAD_MENTION_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;
const PROJECT_ID_PATTERN = new RegExp(`^${PROJECT_ID_SOURCE}$`, "u");
const SECTION_ID_PATTERN = new RegExp(`^${SECTION_ID_SOURCE}$`, "u");
export const MESSAGE_SUFFIX_PATTERN = new RegExp(
  `^#msg=(${MESSAGE_SEQUENCE_SOURCE})`,
  "u",
);
export const INLINE_MENTION_PATTERN = new RegExp(
  `^(?:${MENTION_SOURCE})$`,
  "u",
);

export function isProjectId(value: string): boolean {
  return PROJECT_ID_PATTERN.test(value);
}

export function isSectionId(value: string): boolean {
  return SECTION_ID_PATTERN.test(value);
}
