import type { Api, Model } from "@earendil-works/pi-ai";

const DATED_SNAPSHOT_ID = /^(.+?)-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|\d{4})$/u;
const TRAILING_DATE_SUFFIX =
  /-(?:20\d{2}-\d{2}-\d{2}|\d{2}-20\d{2}|20\d{6}|\d{4})$/u;
const SPECIALIZED_MODEL =
  /(?:^|[-\s])(healthcare|customtools|robotics|deep[-\s]?research|cyber|audio|realtime|transcribe|tts|embed|moderation|image|vision[-\s]only|guard|safeguard|shield|ocr)(?:$|[-\s])/iu;
const DELIVERY_VARIANT = /(?:^|[-\s(])(highspeed|fast|batch)(?:$|[-\s)])/iu;
const PREVIEW_MODEL = /(?:^|[-\s(])preview(?:$|[-\s)])/iu;
const PARAMS_BILLIONS = /(?:^|[-\s])(\d+(?:\.\d+)?)b(?=$|[-\s])/iu;

const SLUG_VERSION_PATTERNS: readonly RegExp[] = [
  /^(claude)-(?:[a-z]+)-(\d+)(?:[.-](\d+))?(?=$|[-.\s])/u,
  /^(gpt)-(\d+)(?:\.(\d+))?(?=[a-z]?$|[-.\s]|[a-z]-)/u,
  /^(o)(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(gemini)-(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(gemma)-(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(grok)-(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(?:zai-)?(glm)-(\d+)(?:[.-](\d+))?(?=$|-)/u,
  /^(kimi)-k(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(minimax)-m(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(deepseek)-[vr](\d+)(?:[.-](\d+))?(?=$|-)/u,
  /^(qwen)-?(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^(mistral)-[a-z]+-(\d+)(?:\.(\d+))?(?=$|-)/u,
  /^([a-z][a-z0-9]*(?:-[a-z]+)?)-v?(\d+)(?:\.(\d+))?(?=$|-)/u,
];

const NAME_VERSION_PATTERN =
  /^([a-z][a-z0-9]*)\s+(?:[a-z]+\s+)?[vmk]?(\d+)(?:\.(\d+))?(?=$|[\s-])/u;

interface TierRule {
  pattern: RegExp;
  bucket: string;
  score: number;
}

const TIER_RULES: readonly TierRule[] = [
  { pattern: /(?:^|[-\s])fable(?:$|[-\s])/iu, bucket: "fable", score: 60 },
  { pattern: /(?:^|[-\s])opus(?:$|[-\s])/iu, bucket: "opus", score: 50 },
  { pattern: /(?:^|[-\s])sonnet(?:$|[-\s])/iu, bucket: "sonnet", score: 40 },
  { pattern: /(?:^|[-\s])haiku(?:$|[-\s])/iu, bucket: "haiku", score: 20 },
  { pattern: /(?:^|[-\s])neon(?:$|[-\s])/iu, bucket: "neon", score: 55 },
  { pattern: /(?:^|[-\s])carbon(?:$|[-\s])/iu, bucket: "carbon", score: 50 },
  {
    pattern: /(?:^|[-\s])hydrogen(?:$|[-\s])/iu,
    bucket: "hydrogen",
    score: 30,
  },
  { pattern: /(?:^|[-\s])argon(?:$|[-\s])/iu, bucket: "argon", score: 15 },
  { pattern: /(?:^|[-\s])astra(?:$|[-\s])/iu, bucket: "astra", score: 60 },
  { pattern: /(?:^|[-\s])sol(?:$|[-\s])/iu, bucket: "sol", score: 50 },
  { pattern: /(?:^|[-\s])terra(?:$|[-\s])/iu, bucket: "terra", score: 35 },
  { pattern: /(?:^|[-\s])luna(?:$|[-\s])/iu, bucket: "luna", score: 15 },
  {
    pattern: /(?:^|[-\s])flash[-\s]?lite(?:$|[-\s])/iu,
    bucket: "flash-lite",
    score: 10,
  },
  { pattern: /(?:^|[-\s])(ultra|max)(?:$|[-\s])/iu, bucket: "max", score: 55 },
  {
    pattern: /(?:^|[-\s])(pro|large)(?:$|[-\s])/iu,
    bucket: "pro",
    score: 45,
  },
  {
    pattern: /(?:^|[-\s])(codex|code)(?:$|[-\s])/iu,
    bucket: "codex",
    score: 42,
  },
  {
    pattern: /(?:^|[-\s])(plus|medium)(?:$|[-\s])/iu,
    bucket: "medium",
    score: 35,
  },
  {
    pattern: /(?:^|[-\s])(flash|mini|small)(?:$|[-\s])/iu,
    bucket: "mini",
    score: 20,
  },
  {
    pattern: /(?:^|[-\s])(lite|nano)(?:$|[-\s])/iu,
    bucket: "nano",
    score: 10,
  },
];

interface ModelSortKey {
  rank: number;
  family: string;
  version: readonly [number, number] | null;
  tierBucket: string;
  tierScore: number;
  specialized: boolean;
  deliveryVariant: boolean;
  reasoning: boolean;
  cost: number;
  preview: boolean;
  paramsB: number;
  name: string;
  id: string;
}

interface FamilyStats {
  count: number;
  hasVersioned: boolean;
  hasNonSpecialized: boolean;
}

function detectTier(text: string): { bucket: string; score: number } {
  for (const rule of TIER_RULES) {
    if (rule.pattern.test(text)) {
      return { bucket: rule.bucket, score: rule.score };
    }
  }
  return { bucket: "base", score: 38 };
}

function parseSortKey(model: Model<Api>): ModelSortKey {
  const slashIndex = model.id.lastIndexOf("/");
  const prefix =
    slashIndex > 0 ? model.id.slice(0, slashIndex).toLowerCase() : "";
  const slug = (
    slashIndex >= 0 ? model.id.slice(slashIndex + 1) : model.id
  ).toLowerCase();
  const cleanedSlug = slug.replace(TRAILING_DATE_SUFFIX, "");

  let family = "";
  let version: readonly [number, number] | null = null;
  for (const pattern of SLUG_VERSION_PATTERNS) {
    const match = cleanedSlug.match(pattern);
    if (match === null) {
      continue;
    }
    const major = Number(match[2]);
    if (major >= 100) {
      continue;
    }
    const minor = match[3] !== undefined ? Number(match[3]) : 0;
    family = prefix ? `${prefix}/${match[1]}` : match[1]!;
    version = [major, minor];
    break;
  }

  if (version === null) {
    const nameMatch = model.name.toLowerCase().match(NAME_VERSION_PATTERN);
    if (nameMatch !== null) {
      const major = Number(nameMatch[2]);
      if (major < 100) {
        const minor = nameMatch[3] !== undefined ? Number(nameMatch[3]) : 0;
        family = prefix ? `${prefix}/${nameMatch[1]}` : nameMatch[1]!;
        version = [major, minor];
      }
    }
  }

  if (family === "") {
    const firstWord = cleanedSlug.split(/[-_]/u)[0] || cleanedSlug;
    family = prefix ? `${prefix}/${firstWord}` : firstWord;
  }

  const combinedText = `${cleanedSlug} ${model.name}`;
  const tier = detectTier(combinedText);
  const paramsMatch = combinedText.match(PARAMS_BILLIONS);
  const inputCost = Number.isFinite(model.cost.input) ? model.cost.input : 0;
  const outputCost = Number.isFinite(model.cost.output) ? model.cost.output : 0;

  return {
    rank: model.rank ?? 0,
    family,
    version,
    tierBucket: tier.bucket,
    tierScore: tier.score,
    specialized:
      SPECIALIZED_MODEL.test(model.id) || SPECIALIZED_MODEL.test(model.name),
    deliveryVariant:
      DELIVERY_VARIANT.test(model.id) || DELIVERY_VARIANT.test(model.name),
    reasoning: model.reasoning,
    cost: inputCost + outputCost,
    preview: PREVIEW_MODEL.test(model.id) || PREVIEW_MODEL.test(model.name),
    paramsB: paramsMatch !== null ? Number(paramsMatch[1]) : 0,
    name: model.name,
    id: model.id,
  };
}

export function isShadowedDatedSnapshot(
  model: Pick<Model<Api>, "id">,
  providerModelIds: ReadonlySet<string>,
): boolean {
  const match = model.id.match(DATED_SNAPSHOT_ID);
  if (match === null) {
    return false;
  }
  const base = match[1]!;
  return providerModelIds.has(base) || providerModelIds.has(`${base}-latest`);
}

export function inOfferedOrder(models: readonly Model<Api>[]): Model<Api>[] {
  const keyed = models.map((model) => ({ model, key: parseSortKey(model) }));
  const families = new Map<string, FamilyStats>();
  const maxMinorByTier = new Map<string, number>();

  for (const { key } of keyed) {
    const existing = families.get(key.family) ?? {
      count: 0,
      hasVersioned: false,
      hasNonSpecialized: false,
    };
    existing.count += 1;
    if (key.version !== null) {
      existing.hasVersioned = true;
    }
    if (!key.specialized) {
      existing.hasNonSpecialized = true;
    }
    families.set(key.family, existing);

    if (key.version !== null && !key.specialized && !key.deliveryVariant) {
      const tierKey = `${key.family}\0${key.version[0]}\0${key.tierBucket}`;
      const prev = maxMinorByTier.get(tierKey);
      if (prev === undefined || key.version[1] > prev) {
        maxMinorByTier.set(tierKey, key.version[1]);
      }
    }
  }

  const isLatestInTier = (key: ModelSortKey): boolean => {
    if (key.version === null || key.specialized || key.deliveryVariant) {
      return false;
    }
    const tierKey = `${key.family}\0${key.version[0]}\0${key.tierBucket}`;
    return maxMinorByTier.get(tierKey) === key.version[1];
  };

  keyed.sort((left, right) => {
    const a = left.key;
    const b = right.key;
    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    if (a.family !== b.family) {
      const fa = families.get(a.family)!;
      const fb = families.get(b.family)!;
      if (fa.hasNonSpecialized !== fb.hasNonSpecialized) {
        return fa.hasNonSpecialized ? -1 : 1;
      }
      if (fa.hasVersioned !== fb.hasVersioned) {
        return fa.hasVersioned ? -1 : 1;
      }
      if (fa.count !== fb.count) {
        return fb.count - fa.count;
      }
      return a.family.localeCompare(b.family);
    }
    if (a.specialized !== b.specialized) {
      return a.specialized ? 1 : -1;
    }
    if ((a.version !== null) !== (b.version !== null)) {
      return a.version !== null ? -1 : 1;
    }
    if (a.version !== null && b.version !== null) {
      if (a.version[0] !== b.version[0]) {
        return b.version[0] - a.version[0];
      }
      const aLatest = isLatestInTier(a);
      const bLatest = isLatestInTier(b);
      if (aLatest !== bLatest) {
        return aLatest ? -1 : 1;
      }
      if (aLatest && bLatest) {
        if (a.tierScore !== b.tierScore) {
          return b.tierScore - a.tierScore;
        }
        if (a.version[1] !== b.version[1]) {
          return b.version[1] - a.version[1];
        }
      } else {
        if (a.version[1] !== b.version[1]) {
          return b.version[1] - a.version[1];
        }
        if (a.tierScore !== b.tierScore) {
          return b.tierScore - a.tierScore;
        }
      }
    }
    if (a.reasoning !== b.reasoning) {
      return a.reasoning ? -1 : 1;
    }
    if (a.deliveryVariant !== b.deliveryVariant) {
      return a.deliveryVariant ? 1 : -1;
    }
    if (a.tierScore !== b.tierScore) {
      return b.tierScore - a.tierScore;
    }
    if (a.cost !== b.cost) {
      return b.cost - a.cost;
    }
    if (a.preview !== b.preview) {
      return a.preview ? 1 : -1;
    }
    if (a.paramsB !== b.paramsB) {
      return b.paramsB - a.paramsB;
    }
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  return keyed.map((entry) => entry.model);
}

export function partitionOfferedModels(models: readonly Model<Api>[]): {
  primary: Model<Api>[];
  selectedOnly: Model<Api>[];
} {
  const ids = new Set(models.map((model) => model.id));
  const primary: Model<Api>[] = [];
  const selectedOnly: Model<Api>[] = [];
  for (const model of models) {
    if (isShadowedDatedSnapshot(model, ids)) {
      selectedOnly.push(model);
    } else {
      primary.push(model);
    }
  }
  return {
    primary: inOfferedOrder(primary),
    selectedOnly: inOfferedOrder(selectedOnly),
  };
}
