import type { Hono } from "hono";
import {
  registrySkillEntriesRequestSchema,
  registrySkillInstallRequestSchema,
  type RegistrySkill,
  type RegistrySkillInstallJob,
} from "@bb/server-contract";
import { ApiError } from "../errors.js";
import { createJobRegistry } from "../services/lib/job-registry.js";
import { installServerRegistrySkill } from "../services/skills/registry-skill-install.js";
import type { AppDeps } from "../types.js";

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 100;

export function parsePageParameter(value: string | undefined): number {
  if (value === undefined) return 0;
  const page = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(page) || page > MAX_PAGE) {
    throw new ApiError(
      400,
      "invalid_request",
      `page must be a nonnegative integer no greater than ${MAX_PAGE}`,
    );
  }
  return page;
}

export function parsePerPageParameter(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (!/^\d+$/u.test(value)) {
    throw new ApiError(
      400,
      "invalid_request",
      "perPage must be a positive integer",
    );
  }
  const perPage = Number(value);
  if (
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    perPage > MAX_PAGE_SIZE
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `perPage must be between 1 and ${MAX_PAGE_SIZE}`,
    );
  }
  return perPage;
}

export function registerSkillsRegistryRoutes(app: Hono, deps: AppDeps): void {
  const registry = deps.skillRegistry;

  app.get("/skills-registry", async (context) => {
    const query = context.req.query("q") ?? "";
    const page = parsePageParameter(context.req.query("page"));
    const perPage = parsePerPageParameter(context.req.query("perPage"));
    return context.json(
      await registry.use((api) => api.search({ query, page, perPage })),
    );
  });

  app.get("/skills-registry/entry", async (context) => {
    const id = context.req.query("id");
    if (id === undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        "Expected a registry skill ID",
      );
    }
    return context.json(
      await registry.use((api) => api.get({ registrySkillId: id })),
    );
  });

  app.post("/skills-registry/entries", async (context) => {
    const body = registrySkillEntriesRequestSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!body.success) {
      throw new ApiError(400, "invalid_request", "Expected registry skill ids");
    }
    const ids = [...new Set(body.data.ids)];
    const entries = await registry.use((api) =>
      Promise.all(
        ids.map((id): Promise<RegistrySkill | null> =>
          api.get({ registrySkillId: id }).catch(() => null),
        ),
      ),
    );
    return context.json({
      entries: entries.filter((entry) => entry !== null),
    });
  });

  app.get("/skills-registry/repository-stars", async (context) => {
    const source = context.req.query("source") ?? "";
    return context.json(
      await registry.use((api) => api.repositoryStars({ source })),
    );
  });

  app.get("/skills-registry/detail", async (context) => {
    const source = context.req.query("source") ?? "";
    const skillId = context.req.query("skillId") ?? "";
    return context.json(
      await registry.use((api) => api.detail({ source, skillId })),
    );
  });

  const installJobs = createJobRegistry<RegistrySkillInstallJob>({
    isActive: (job) => job.state === "running",
    fail: ({ id, registrySkillId }, error) => ({
      id,
      registrySkillId,
      state: "failed",
      error: error instanceof Error ? error.message : String(error),
    }),
    notifyChanged: () => {},
  });

  async function startInstallJob(
    input: unknown,
  ): Promise<RegistrySkillInstallJob> {
    const body = registrySkillInstallRequestSchema.safeParse(input);
    if (!body.success) {
      throw new ApiError(400, "invalid_request", "Expected registrySkillId");
    }
    const { registrySkillId } = body.data;
    const registrySkill = await registry.use((api) =>
      api.get({ registrySkillId }),
    );
    return installJobs.start({
      key: registrySkill.id,
      lane: registrySkill.id,
      create: (id) => ({
        id,
        registrySkillId: registrySkill.id,
        state: "running",
      }),
      run: async ({ job }) => {
        const result = await installServerRegistrySkill({
          dataDir: deps.config.dataDir,
          download: (directory) =>
            registry.use((api) =>
              api.download({ registrySkillId: registrySkill.id, directory }),
            ),
          registrySkillId: registrySkill.id,
          skillId: registrySkill.skillId,
        });
        return { ...job, state: "completed", filePath: result.filePath };
      },
    });
  }

  app.post("/skills-registry/install", async (context) => {
    const job = await startInstallJob(
      await context.req.json().catch(() => null),
    );
    const outcome = await installJobs.settled(job.id);
    if (outcome?.job.state !== "completed") throw outcome?.error;
    return context.json({ ok: true, filePath: outcome.job.filePath });
  });

  app.post("/skills-registry/install-jobs", async (context) => {
    const job = await startInstallJob(
      await context.req.json().catch(() => null),
    );
    return context.json({ job }, 202);
  });

  app.get("/skills-registry/install-jobs/:jobId", (context) => {
    const job = installJobs.get(context.req.param("jobId"));
    if (job === undefined) {
      throw new ApiError(
        404,
        "registry_skill_install_job_not_found",
        "Unknown skill install job; the server may have restarted",
      );
    }
    return context.json({ job });
  });
}
