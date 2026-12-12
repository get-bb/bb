import { Fzf } from "fzf";
import type { FzfResultItem, Selector, Tiebreaker } from "fzf";

type FuzzyPathGetter<T> = (item: T) => string;
type FuzzyTextGetter<T> = (item: T) => string;
type FuzzyTextAliasesGetter<T> = (item: T) => readonly string[];

interface FuzzyMatch<T> {
  item: T;
  score: number;
  positions: number[];
}

interface FuzzyMatchPathsArgs<T> {
  items: readonly T[];
  query: string;
  getPath: FuzzyPathGetter<T>;
  limit: number;
}

interface FuzzyMatchTextArgs<T> {
  items: readonly T[];
  query: string;
  getText: FuzzyTextGetter<T>;
  getAliases?: FuzzyTextAliasesGetter<T>;
  limit: number;
}

interface RankedPathMatch<T> {
  item: T;
  path: string;
  positions: number[];
  score: number;
  start: number;
}

interface NormalizedPathItem<T> {
  item: T;
  path: string;
}

interface NormalizedTextCandidate<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  isAlias: boolean;
}

interface RankedTextMatch<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  positions: number[];
  score: number;
  start: number;
}

interface PathQueryParts {
  directoryPrefix: string;
  leafQuery: string;
}

interface PathSegment {
  text: string;
  start: number;
  isFileName: boolean;
}

interface PathSegmentMatch {
  segmentIndex: number;
  positions: number[];
  score: number;
  start: number;
}

interface ComparableValues {
  query: string;
  value: string;
}

export const FUZZY_MATCH_QUERY_MAX_LENGTH = 256;

const STRUCTURED_QUERY_SEGMENT_MAX_COUNT = 8;
const IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH = 2;
const FZF_MAX_SCORE_PER_QUERY_CHAR = 32;

enum PathIntentRank {
  PlainFzf = 0,
  DirectorySegmentPrefix = 1,
  StructuredPath = 2,
  ExactDirectoryPrefix = 3,
}

const PATH_INTENT_SCORE = {
  rankUnit: 1_000_000,
  directorySegmentExact: 30_000,
  directorySegmentPrefix: 25_000,
  rootDirectorySegment: 5_000,
  consecutiveSegment: 5_000,
  leafSegment: 50_000,
};

const PATH_RELEVANCE_SCORE = {
  baseNameContains: 10_000,
  baseNameSubsequence: 5_000,
  pathContains: 1_000,
  repeatedPathHit: 500,
};

const TEXT_RELEVANCE_SCORE = {
  exact: 20_000,
  prefix: 15_000,
  contains: 10_000,
  subsequence: 5_000,
};

const PRIMARY_TEXT_SCORE = 1_000_000;

function byPathStartAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
): number {
  return left.start - right.start;
}

function byPathLengthAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
  selector: Selector<T>,
): number {
  return selector(left.item).length - selector(right.item).length;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}

function getBaseName(path: string): string {
  const separatorIndex = path.lastIndexOf("/");
  if (separatorIndex === -1) {
    return path;
  }
  return path.slice(separatorIndex + 1);
}

function getPathQueryParts(query: string): PathQueryParts {
  const lastSlashIndex = query.lastIndexOf("/");
  return {
    directoryPrefix: query.slice(0, lastSlashIndex + 1),
    leafQuery: query.slice(lastSlashIndex + 1),
  };
}

function getComparableValues(query: string, value: string): ComparableValues {
  if (query !== query.toLowerCase()) {
    return { query, value };
  }
  return { query, value: value.toLowerCase() };
}

function getCaseInsensitiveComparableValues(
  query: string,
  value: string,
): ComparableValues {
  return {
    query: query.toLowerCase(),
    value: value.toLowerCase(),
  };
}

function startsWithQueryCase(value: string, query: string): boolean {
  const comparable = getComparableValues(query, value);
  return comparable.value.startsWith(comparable.query);
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0;
  for (const char of value) {
    if (char === query[queryIndex]) {
      queryIndex += 1;
    }
    if (queryIndex === query.length) {
      return true;
    }
  }
  return query.length === 0;
}

function countOccurrences(value: string, query: string): number {
  if (!query) {
    return 0;
  }

  let count = 0;
  let startIndex = 0;
  for (;;) {
    const foundIndex = value.indexOf(query, startIndex);
    if (foundIndex === -1) {
      return count;
    }
    count += 1;
    startIndex = foundIndex + query.length;
  }
}

function getPathRelevanceBonus(path: string, query: string): number {
  const comparable = getComparableValues(query, path);
  const baseName = getBaseName(comparable.value);

  let bonus = 0;
  if (baseName.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameContains;
  }
  if (isSubsequence(comparable.query, baseName)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameSubsequence;
  }
  if (comparable.value.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.pathContains;
  }

  return (
    bonus +
    countOccurrences(comparable.value, comparable.query) *
      PATH_RELEVANCE_SCORE.repeatedPathHit
  );
}

function getRankedScore(rank: PathIntentRank, score: number): number {
  return rank * PATH_INTENT_SCORE.rankUnit + score;
}

function compareRankedMatches<T>(
  left: RankedPathMatch<T>,
  right: RankedPathMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.path.length !== right.path.length) {
    return left.path.length - right.path.length;
  }
  if (left.path < right.path) {
    return -1;
  }
  if (left.path > right.path) {
    return 1;
  }
  return 0;
}

function splitPathSegments(path: string): PathSegment[] {
  const segmentNames = path.split("/");
  let start = 0;
  return segmentNames.map((text, index) => {
    const segment = {
      text,
      start,
      isFileName: index === segmentNames.length - 1,
    };
    start += text.length + 1;
    return segment;
  });
}

function getPrefixPositions(length: number): number[] {
  return Array.from({ length }, (_, index) => index);
}

function mergePositions(left: number[], right: number[]): number[] {
  return [...new Set([...left, ...right])].sort((a, b) => a - b);
}

type SegmentMatches = ReadonlyMap<string, FzfResultItem<string>>;

function getPathSegmentMatch(
  matches: SegmentMatches,
  pathSegments: readonly PathSegment[],
  startSegmentIndex: number,
  skipFileName: boolean,
): PathSegmentMatch | null {
  let best: FzfResultItem<string> | undefined;
  let segmentIndex = -1;
  const end = pathSegments.length - (skipFileName ? 1 : 0);
  for (let index = startSegmentIndex; index < end; index += 1) {
    const match = matches.get(pathSegments[index].text);
    if (!match) continue;
    if (
      !best ||
      match.score > best.score ||
      (match.score === best.score &&
        (match.start < best.start ||
          (match.start === best.start && match.item.length < best.item.length)))
    ) {
      best = match;
      segmentIndex = index;
    }
  }
  if (!best) return null;

  const segment = pathSegments[segmentIndex];
  return {
    segmentIndex,
    positions: [...best.positions].map((position) => segment.start + position),
    score: best.score,
    start: segment.start + best.start,
  };
}

function getDirectorySegmentPrefixPathMatch<T>(
  item: NormalizedPathItem<T>,
  query: string,
): RankedPathMatch<T> | null {
  if (query.length < IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH) {
    return null;
  }

  let bestMatch: PathSegmentMatch | null = null;
  for (const [segmentIndex, segment] of splitPathSegments(
    item.path,
  ).entries()) {
    if (segment.isFileName) {
      continue;
    }
    const comparable = getComparableValues(query, segment.text);
    let score: number;
    if (comparable.value === comparable.query) {
      score = PATH_INTENT_SCORE.directorySegmentExact;
    } else if (comparable.value.startsWith(comparable.query)) {
      score =
        PATH_INTENT_SCORE.directorySegmentPrefix -
        Math.max(segment.text.length - query.length, 0);
    } else {
      continue;
    }

    if (segment.start === 0) {
      score += PATH_INTENT_SCORE.rootDirectorySegment;
    }

    const match: PathSegmentMatch = {
      segmentIndex,
      positions: Array.from(
        { length: query.length },
        (_, index) => segment.start + index,
      ),
      score,
      start: segment.start,
    };
    if (!bestMatch || comparePathSegmentMatches(match, bestMatch) < 0) {
      bestMatch = match;
    }
  }

  if (!bestMatch) {
    return null;
  }

  return {
    item: item.item,
    path: item.path,
    positions: bestMatch.positions,
    score: getRankedScore(
      PathIntentRank.DirectorySegmentPrefix,
      bestMatch.score,
    ),
    start: bestMatch.start,
  };
}

function comparePathSegmentMatches(
  left: PathSegmentMatch,
  right: PathSegmentMatch,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  return left.start - right.start;
}

function getExactDirectoryPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  const { directoryPrefix, leafQuery } = getPathQueryParts(query);
  const scoped = items.filter(({ path }) =>
    startsWithQueryCase(path, directoryPrefix),
  );
  if (scoped.length === 0) return [];
  const prefixPositions = getPrefixPositions(directoryPrefix.length);
  if (!leafQuery) {
    return scoped.map(({ item, path }) => ({
      item,
      path,
      positions: [...prefixPositions],
      score: getRankedScore(PathIntentRank.ExactDirectoryPrefix, 0),
      start: 0,
    }));
  }

  const tail = (candidate: NormalizedPathItem<T>) =>
    candidate.path.slice(directoryPrefix.length);
  const matcher = new Fzf(scoped, {
    selector: tail,
    casing: "smart-case",
    forward: true,
    sort: false,
  });
  const matches: FzfResultItem<NormalizedPathItem<T>>[] =
    matcher.find(leafQuery);
  return matches.map((match) => ({
    item: match.item.item,
    path: match.item.path,
    positions: mergePositions(
      prefixPositions,
      [...match.positions].map((position) => directoryPrefix.length + position),
    ),
    score: getRankedScore(
      PathIntentRank.ExactDirectoryPrefix,
      match.score + getPathRelevanceBonus(tail(match.item), leafQuery),
    ),
    start: 0,
  }));
}

function getStructuredPathMatch<T>(
  item: NormalizedPathItem<T>,
  pathSegments: readonly PathSegment[],
  matches: readonly SegmentMatches[],
  trailingSlash: boolean,
  leafQuery: string,
): RankedPathMatch<T> | null {
  const positions: number[] = [];
  let score = 0;
  let firstMatchStart: number | null = null;
  let nextSegmentIndex = 0;

  for (
    let querySegmentIndex = 0;
    querySegmentIndex < matches.length;
    querySegmentIndex += 1
  ) {
    const segmentMatch = getPathSegmentMatch(
      matches[querySegmentIndex],
      pathSegments,
      nextSegmentIndex,
      trailingSlash && querySegmentIndex === matches.length - 1,
    );
    if (!segmentMatch) {
      return null;
    }

    positions.push(...segmentMatch.positions);
    firstMatchStart =
      firstMatchStart === null
        ? segmentMatch.start
        : Math.min(firstMatchStart, segmentMatch.start);
    score += segmentMatch.score;
    if (segmentMatch.segmentIndex === nextSegmentIndex) {
      score += PATH_INTENT_SCORE.consecutiveSegment;
    }
    nextSegmentIndex = segmentMatch.segmentIndex + 1;
  }

  const leafSegment = pathSegments[pathSegments.length - 1];
  const leafMatch = matches[matches.length - 1].get(leafSegment.text);
  if (leafMatch) {
    score +=
      PATH_INTENT_SCORE.leafSegment +
      leafMatch.score -
      Math.max(leafSegment.text.length - leafQuery.length, 0);
  }

  return {
    item: item.item,
    path: item.path,
    positions: [...new Set(positions)].sort((left, right) => left - right),
    score: getRankedScore(PathIntentRank.StructuredPath, score),
    start: firstMatchStart ?? 0,
  };
}

function getStructuredPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  const terms = query.split("/").filter((term) => term.length > 0);
  if (terms.length === 0 || terms.length > STRUCTURED_QUERY_SEGMENT_MAX_COUNT) {
    return [];
  }

  const names = new Set<string>();
  const paths = items.map(({ path }) => {
    const segments = splitPathSegments(path);
    for (const segment of segments) names.add(segment.text);
    return segments;
  });
  const matcher = new Fzf([...names], {
    casing: "smart-case",
    forward: true,
    sort: false,
  });
  const matches = terms.map((term) => {
    const byName = new Map<string, FzfResultItem<string>>();
    const results: FzfResultItem<string>[] = matcher.find(term);
    for (const match of results) byName.set(match.item, match);
    return byName;
  });
  const trailingSlash = query.endsWith("/");
  const leafQuery = terms[terms.length - 1];
  return items
    .map((item, index) =>
      getStructuredPathMatch(
        item,
        paths[index],
        matches,
        trailingSlash,
        leafQuery,
      ),
    )
    .filter(isPresent);
}

function getDirectorySegmentPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  return items
    .map((item) => getDirectorySegmentPrefixPathMatch(item, query))
    .filter(isPresent);
}

function isOnlyPathSeparators(query: string): boolean {
  return query.length > 0 && query.split("/").every((segment) => !segment);
}

function getPlainFzfMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  relevanceBonus: number,
): RankedPathMatch<T>[] {
  const tiebreakers: Tiebreaker<NormalizedPathItem<T>>[] = [
    byPathStartAsc,
    byPathLengthAsc,
  ];
  const matcher = new Fzf<readonly NormalizedPathItem<T>[]>(items, {
    selector: (item: NormalizedPathItem<T>) => item.path,
    casing: "smart-case",
    forward: true,
    tiebreakers,
  });

  const matches: FzfResultItem<NormalizedPathItem<T>>[] = matcher.find(query);

  return matches.map((match) => ({
    item: match.item.item,
    path: match.item.path,
    positions: [...match.positions].sort((left, right) => left - right),
    score:
      getRankedScore(PathIntentRank.PlainFzf, match.score) + relevanceBonus,
    start: match.start,
  }));
}

function getMaxFzfScore(query: string): number {
  return query.length * FZF_MAX_SCORE_PER_QUERY_CHAR;
}

function getMaxStructuredPathScore(query: string): number {
  return getRankedScore(
    PathIntentRank.StructuredPath,
    2 * getMaxFzfScore(query) +
      STRUCTURED_QUERY_SEGMENT_MAX_COUNT *
        PATH_INTENT_SCORE.consecutiveSegment +
      PATH_INTENT_SCORE.leafSegment,
  );
}

function isRankedAboveScore<T>(
  matches: readonly RankedPathMatch<T>[],
  limit: number,
  score: number,
): boolean {
  const limitMatch = matches[limit - 1];
  return limitMatch !== undefined && limitMatch.score > score;
}

function rankWithPlainQueryMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
  higherTierMatches: readonly RankedPathMatch<T>[],
): RankedPathMatch<T>[] {
  const candidates = items
    .map((item) => ({
      item,
      relevanceBonus: getPathRelevanceBonus(item.path, query),
    }))
    .sort((left, right) => right.relevanceBonus - left.relevanceBonus);
  const maxFzfScore = getMaxFzfScore(query);
  let topMatches = mergeRankedMatches(higherTierMatches).slice(0, limit);

  let groupStart = 0;
  while (groupStart < candidates.length) {
    const { relevanceBonus } = candidates[groupStart];
    if (isRankedAboveScore(topMatches, limit, relevanceBonus + maxFzfScore)) {
      break;
    }
    let groupEnd = groupStart + 1;
    while (
      groupEnd < candidates.length &&
      candidates[groupEnd].relevanceBonus === relevanceBonus
    ) {
      groupEnd += 1;
    }
    const groupMatches = getPlainFzfMatches(
      candidates.slice(groupStart, groupEnd).map((candidate) => candidate.item),
      query,
      relevanceBonus,
    );
    topMatches = mergeRankedMatches(groupMatches.concat(topMatches)).slice(
      0,
      limit,
    );
    groupStart = groupEnd;
  }

  return topMatches;
}

function rankPathQueryMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  limit: number,
): RankedPathMatch<T>[] {
  if (isOnlyPathSeparators(query)) {
    return [];
  }

  if (query.includes("/")) {
    const exactPrefixMatches = getExactDirectoryPrefixPathMatches(items, query);
    if (exactPrefixMatches.length > 0 && query.endsWith("/")) {
      return mergeRankedMatches(exactPrefixMatches);
    }

    if (exactPrefixMatches.length > 0) {
      const rankedExactPrefixMatches = mergeRankedMatches(exactPrefixMatches);
      if (
        isRankedAboveScore(
          rankedExactPrefixMatches,
          limit,
          getMaxStructuredPathScore(query),
        )
      ) {
        return rankedExactPrefixMatches;
      }
      return mergeRankedMatches(
        exactPrefixMatches.concat(getStructuredPathMatches(items, query)),
      );
    }

    return rankWithPlainQueryMatches(
      items,
      query,
      limit,
      getStructuredPathMatches(items, query),
    );
  }

  return rankWithPlainQueryMatches(
    items,
    query,
    limit,
    getDirectorySegmentPrefixPathMatches(items, query),
  );
}

function mergeRankedMatches<T>(
  matches: readonly RankedPathMatch<T>[],
): RankedPathMatch<T>[] {
  const matchesByItem = new Map<T, RankedPathMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItem.get(match.item);
    if (!existing || compareRankedMatches(match, existing) < 0) {
      matchesByItem.set(match.item, match);
    }
  }

  return [...matchesByItem.values()].sort(compareRankedMatches);
}

function rankedMatchesToFuzzyMatches<T>(
  matches: readonly FuzzyMatch<T>[],
  limit: number,
): FuzzyMatch<T>[] {
  return matches.slice(0, limit).map((match) => ({
    item: match.item,
    score: match.score,
    positions: match.positions,
  }));
}

function getTextRelevanceBonus(text: string, query: string): number {
  const comparable = getCaseInsensitiveComparableValues(query, text);

  if (comparable.value === comparable.query) {
    return TEXT_RELEVANCE_SCORE.exact;
  }
  if (comparable.value.startsWith(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.prefix;
  }
  if (comparable.value.includes(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.contains;
  }
  if (isSubsequence(comparable.query, comparable.value)) {
    return TEXT_RELEVANCE_SCORE.subsequence;
  }

  return 0;
}

function getTextCandidates<T>(
  items: readonly T[],
  getText: FuzzyTextGetter<T>,
  getAliases: FuzzyTextAliasesGetter<T> | undefined,
): NormalizedTextCandidate<T>[] {
  const candidates: NormalizedTextCandidate<T>[] = [];
  let itemIndex = 0;
  for (const item of items) {
    const text = getText(item);
    if (text.length > 0) {
      candidates.push({
        item,
        itemIndex,
        text,
        textIndex: 0,
        isAlias: false,
      });
    }
    const aliases = getAliases?.(item) ?? [];
    let aliasIndex = 0;
    for (const alias of aliases) {
      if (alias.length > 0) {
        candidates.push({
          item,
          itemIndex,
          text: alias,
          textIndex: aliasIndex + 1,
          isAlias: true,
        });
      }
      aliasIndex += 1;
    }
    itemIndex += 1;
  }
  return candidates;
}

function compareRankedTextMatches<T>(
  left: RankedTextMatch<T>,
  right: RankedTextMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.textIndex !== right.textIndex) {
    return left.textIndex - right.textIndex;
  }
  if (left.text.length !== right.text.length) {
    return left.text.length - right.text.length;
  }
  if (left.text < right.text) {
    return -1;
  }
  if (left.text > right.text) {
    return 1;
  }
  return left.itemIndex - right.itemIndex;
}

function rankTextQueryMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  query: string,
): RankedTextMatch<T>[] {
  const tiebreakers: Tiebreaker<NormalizedTextCandidate<T>>[] = [
    byPathStartAsc,
    byPathLengthAsc,
  ];
  const matcher = new Fzf<readonly NormalizedTextCandidate<T>[]>(candidates, {
    selector: (candidate: NormalizedTextCandidate<T>) => candidate.text,
    casing: "case-insensitive",
    forward: true,
    tiebreakers,
  });

  const matches: FzfResultItem<NormalizedTextCandidate<T>>[] =
    matcher.find(query);

  return matches
    .map((match) => ({
      item: match.item.item,
      itemIndex: match.item.itemIndex,
      text: match.item.text,
      textIndex: match.item.textIndex,
      positions: [...match.positions].sort((left, right) => left - right),
      score:
        match.score +
        getTextRelevanceBonus(match.item.text, query) +
        (match.item.isAlias ? 0 : PRIMARY_TEXT_SCORE),
      start: match.start,
    }))
    .sort(compareRankedTextMatches);
}

function mergeRankedTextMatches<T>(
  matches: readonly RankedTextMatch<T>[],
): RankedTextMatch<T>[] {
  const matchesByItemIndex = new Map<number, RankedTextMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItemIndex.get(match.itemIndex);
    if (!existing || compareRankedTextMatches(match, existing) < 0) {
      matchesByItemIndex.set(match.itemIndex, match);
    }
  }

  return [...matchesByItemIndex.values()].sort(compareRankedTextMatches);
}

const MAX_ASCII_CODE = 0x7f;
const UPPERCASE_A_CODE = 0x41;
const UPPERCASE_Z_CODE = 0x5a;
const ASCII_CASE_OFFSET = 0x20;

function getPathCandidateNeedle(query: string): string | null {
  const needle = query.replaceAll("/", "").toLowerCase();
  if (needle.length === 0 || !isAscii(needle)) {
    return null;
  }
  return needle;
}

function isAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > MAX_ASCII_CODE) {
      return false;
    }
  }
  return true;
}

function mayContainPathCandidateNeedle(needle: string, path: string): boolean {
  let needleIndex = 0;
  for (
    let pathIndex = 0;
    pathIndex < path.length && needleIndex < needle.length;
    pathIndex += 1
  ) {
    let code = path.charCodeAt(pathIndex);
    if (code > MAX_ASCII_CODE) {
      return true;
    }
    if (code >= UPPERCASE_A_CODE && code <= UPPERCASE_Z_CODE) {
      code += ASCII_CASE_OFFSET;
    }
    if (code === needle.charCodeAt(needleIndex)) {
      needleIndex += 1;
    }
  }
  return needleIndex === needle.length;
}

export function fuzzyMatchPaths<T>(
  args: FuzzyMatchPathsArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  if (!args.query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  const pathQuery = args.query.replaceAll("\\", "/");
  const normalizedQuery = /[A-Z]/.test(pathQuery)
    ? pathQuery
    : pathQuery.toLowerCase();
  if (normalizedQuery.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  const candidateNeedle = getPathCandidateNeedle(normalizedQuery);
  const normalizedItems: NormalizedPathItem<T>[] = [];
  for (const item of args.items) {
    const path = args.getPath(item).replaceAll("\\", "/");
    if (
      candidateNeedle === null ||
      mayContainPathCandidateNeedle(candidateNeedle, path)
    ) {
      normalizedItems.push({ item, path });
    }
  }

  return rankedMatchesToFuzzyMatches(
    rankPathQueryMatches(normalizedItems, normalizedQuery, args.limit),
    args.limit,
  );
}

export function fuzzyMatchText<T>(
  args: FuzzyMatchTextArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  const query = args.query.trim();
  if (!query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  if (query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  return rankedMatchesToFuzzyMatches(
    mergeRankedTextMatches(
      rankTextQueryMatches(
        getTextCandidates(args.items, args.getText, args.getAliases),
        query,
      ),
    ),
    args.limit,
  );
}

interface SearchPickerOptionsArgs<T> {
  options: readonly T[];
  query: string;
  getLabel: (option: T) => string;
  getAliases?: (option: T) => readonly string[];
}

interface PickerTermMatch {
  score: number;
  typoCount: number;
}

function isWithinOnePickerEdit(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;

  let index = 0;
  while (index < left.length && left[index] === right[index]) index += 1;

  if (left.length !== right.length) {
    const [longer, shorter] =
      left.length > right.length ? [left, right] : [right, left];
    return longer.slice(index + 1) === shorter.slice(index);
  }

  return (
    left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] &&
      left[index + 1] === right[index] &&
      left.slice(index + 2) === right.slice(index + 2))
  );
}

function rankPickerTermMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  term: string,
): Map<number, PickerTermMatch> {
  const matches = new Map<number, PickerTermMatch>();
  for (const match of mergeRankedTextMatches(
    rankTextQueryMatches(candidates, term),
  )) {
    matches.set(match.itemIndex, { score: match.score, typoCount: 0 });
  }

  if (/^\p{L}{5,}$/u.test(term)) {
    for (const { itemIndex, text } of candidates) {
      if (matches.has(itemIndex)) continue;
      const words = text.toLowerCase().match(/\p{L}+/gu);
      if (words?.some((word) => isWithinOnePickerEdit(word, term))) {
        matches.set(itemIndex, { score: 0, typoCount: 1 });
      }
    }
  }
  return matches;
}

export function searchPickerOptions<T>({
  options,
  query,
  getLabel,
  getAliases,
}: SearchPickerOptionsArgs<T>): readonly T[] {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length === 0) {
    return options;
  }
  if (
    options.length === 0 ||
    normalizedQuery.length > FUZZY_MATCH_QUERY_MAX_LENGTH
  ) {
    return [];
  }

  const terms = [...new Set(normalizedQuery.toLowerCase().split(/\s+/u))];
  const candidates = getTextCandidates(options, getLabel, getAliases);
  const matches = rankPickerTermMatches(candidates, terms[0]);
  if (terms.length === 1) {
    return [...matches.keys()].map((index) => options[index]);
  }

  for (const term of terms.slice(1)) {
    if (matches.size === 0) return [];
    const termMatches = rankPickerTermMatches(
      candidates.filter(({ itemIndex }) => matches.has(itemIndex)),
      term,
    );
    for (const [index, match] of matches) {
      const next = termMatches.get(index);
      if (next) {
        match.score += next.score;
        match.typoCount += next.typoCount;
      } else {
        matches.delete(index);
      }
    }
  }

  return [...matches]
    .sort(
      ([leftIndex, left], [rightIndex, right]) =>
        left.typoCount - right.typoCount ||
        right.score - left.score ||
        leftIndex - rightIndex,
    )
    .map(([index]) => options[index]);
}
