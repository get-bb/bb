import { registerCustomLanguage, registerCustomTheme } from "@pierre/diffs";
import { bundledLanguages, type BundledLanguage } from "shiki/langs";
import {
  getOrCreateWorkerPoolSingleton,
  terminateWorkerPoolSingleton,
  type WorkerPoolManager,
} from "@pierre/diffs/worker";
import { registerResolvedCodeThemeFiles } from "./code-theme-registration";
import { createDiffWorker, getDiffWorkerPoolSize } from "./diff-worker-pool";
import {
  useSyncPierreWorkerPoolTheme,
  type CodeThemePair,
} from "./pierre-worker-pool-theme";

const WORKER_POOL_OPTIONS = {
  workerFactory: createDiffWorker,
  poolSize: getDiffWorkerPoolSize(),
};

const COMPONENT_LANGUAGES = ["vue", "svelte", "astro"] as const;
let componentLanguagesRegistered = false;

function isBundledLanguage(name: string): name is BundledLanguage {
  return Object.hasOwn(bundledLanguages, name);
}

function registerComponentLanguages(): void {
  if (componentLanguagesRegistered) return;
  componentLanguagesRegistered = true;
  for (const lang of COMPONENT_LANGUAGES) {
    registerCustomLanguage(lang, async () => {
      const grammars = (await bundledLanguages[lang]()).default;
      const lazyNames =
        grammars.find((grammar) => grammar.name === lang)?.embeddedLangsLazy ??
        [];
      const lazyGrammars = await Promise.all(
        lazyNames
          .filter(isBundledLanguage)
          .map(async (name) => (await bundledLanguages[name]()).default),
      );
      return { default: [...lazyGrammars.flat(), ...grammars] };
    });
  }
}

export function acquirePierreWorkerPool(
  theme: CodeThemePair,
): WorkerPoolManager {
  registerResolvedCodeThemeFiles(registerCustomTheme);
  registerComponentLanguages();
  return getOrCreateWorkerPoolSingleton({
    poolOptions: WORKER_POOL_OPTIONS,
    highlighterOptions: { theme },
  });
}

export function releasePierreWorkerPool(): void {
  terminateWorkerPoolSingleton();
}

export function PierreWorkerPoolThemeSync({
  pool,
  constructedTheme,
}: {
  pool: WorkerPoolManager;
  constructedTheme: CodeThemePair;
}) {
  useSyncPierreWorkerPoolTheme(pool, constructedTheme);
  return null;
}
