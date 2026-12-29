import { createBrowserBbSdk } from "@bb/sdk/browser";
import type { Client, Skills } from "@get-bb/plugin";

type Registry = Client<typeof Skills, "app">["registry"];

const { skills } = createBrowserBbSdk({
  baseUrl: "http://localhost",
  fetch: (...args) => fetch(...args),
});
const api = skills.registry;

export const registry: Registry = {
  search: api.search,
  get: (registrySkillId, options) => api.get({ ...options, registrySkillId }),
  entries: (registrySkillIds, options) =>
    api.entries({ ...options, registrySkillIds }),
  detail: (skillId, options) => api.detail({ ...options, skillId }),
  repositoryStars: (source, options) =>
    api.repositoryStars({ ...options, source }),
  install: (registrySkillId) => api.install({ registrySkillId }),
};
export const skillsService = { ...skills, registry };
