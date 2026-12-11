import type { ExtensionHandler, JsonObject } from "./extensions.js";
import type { ConnectionNames } from "./names.js";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

function rewriteResources(
  entries: JsonObject[keyof JsonObject],
  names: ConnectionNames,
): JsonObject[keyof JsonObject] {
  if (!Array.isArray(entries)) return entries;
  return entries.map((entry) =>
    typeof entry === "object" &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof entry.uri === "string"
      ? { ...entry, uri: names.uri(entry.uri) }
      : entry,
  );
}

export function exposedSkill(
  skill: JsonObject,
  names: ConnectionNames,
): JsonObject {
  return {
    ...skill,
    ...(typeof skill.uri === "string" ? { uri: names.uri(skill.uri) } : {}),
    ...(skill.resources === undefined
      ? {}
      : { resources: rewriteResources(skill.resources, names) }),
  };
}

export const SKILLS_HANDLER: ExtensionHandler = {
  id: SKILLS_EXTENSION,
  advertise(offers): JsonObject {
    return {
      directoryRead: offers.some((settings) => settings.directoryRead === true),
    };
  },
  forward: () => ({}),
  methods: {
    "skills/list": {
      cacheable: true,
      route: { kind: "every", list: "skills", item: exposedSkill },
    },
    "skills/get": {
      cacheable: true,
      route: {
        kind: "uri",
        param: "uri",
        result(result, names) {
          const skill = result.skill;
          return typeof skill === "object" &&
            skill !== null &&
            !Array.isArray(skill)
            ? { ...result, skill: exposedSkill(skill, names) }
            : result;
        },
      },
    },
    "resources/directory/read": {
      offered: (settings) => settings.directoryRead === true,
      cacheable: true,
      route: {
        kind: "uri",
        param: "uri",
        result: (result, names) => ({
          ...result,
          resources: rewriteResources(result.resources, names),
        }),
      },
    },
  },
};
