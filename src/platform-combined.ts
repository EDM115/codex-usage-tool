import { createModelCatalog, resolveModelAt } from "./model-catalog";
import {
  DAY_SECONDS,
  platformReportDimensions,
  platformTokenMeasures,
  type PlatformTokenMeasures,
} from "./platform-data";
import type { DailyUsage, TokenBreakdown, UsageDataset } from "./types";
import { addBreakdown, clampDate, dateKey, eachDate, ZERO_BREAKDOWN } from "./util";

type PlatformTokenContribution = {
  breakdown: TokenBreakdown;
  cacheRateInputTokens: number;
  cachedInputTokensForRate: number;
  reasoningMetricOutputTokens: number;
  reasoningOutputTokensForRate: number;
};

export type PlatformServiceTierContribution = PlatformTokenContribution & { serviceTier?: string };

export type PlatformModelContribution = PlatformTokenContribution & {
  serviceTiers: PlatformServiceTierContribution[];
};

export type PlatformContributionDimensions = {
  models: Record<string, PlatformModelContribution>;
  unreportedModel?: PlatformModelContribution;
  serviceTiers: PlatformServiceTierContribution[];
};

export type PlatformDailyContribution = PlatformTokenContribution & {
  models: Record<string, TokenBreakdown>;
  billedCostUsd?: number;
  dimensions?: PlatformContributionDimensions;
};

export type CombinedUsageDay = DailyUsage & { platform?: PlatformDailyContribution };

type CombinedUsageInput = Pick<
  UsageDataset,
  "daily" | "platform" | "dateRange" | "timezone" | "codexHomes" | "authentication"
> & {
  local: Pick<UsageDataset["local"], "events">;
};

const MODEL_CATALOG = createModelCatalog();
const DAY_MS = DAY_SECONDS * 1000;

// The organization endpoints document distinct completion, embedding, and moderation token meters
const TOKEN_CAPABILITIES = new Set(["completions", "embeddings", "moderations"]);
const CHATGPT_PLANS = new Set([
  "free",
  "go",
  "plus",
  "pro",
  "prolite",
  "promax",
  "team",
  "business",
  "enterprise",
  "edu",
  "education",
  "edu_plus",
  "edu_pro",
]);

export function buildCombinedPlatformUsage(dataset: CombinedUsageInput): {
  daily: CombinedUsageDay[];
  contributions: Record<string, PlatformDailyContribution>;
  withheldDates: string[];
} {
  const contributions = collectContributions(dataset);
  if (!contributions.size) return { daily: dataset.daily, contributions: {}, withheldDates: [] };

  const possibleOverlap = potentiallyOverlappingDates(dataset);
  const withheldDates: string[] = [];
  const days = new Map<string, CombinedUsageDay>(dataset.daily.map((day) => [day.date, day]));
  for (const [date, platform] of contributions) {
    if (possibleOverlap.has(date)) {
      withheldDates.push(date);
      contributions.delete(date);
      continue;
    }
    const codex = days.get(date) ?? emptyDay(date);
    days.set(date, {
      ...codex,
      totalTokens: codex.totalTokens + platform.breakdown.totalTokens,
      estimatedCostUsd: codex.estimatedCostUsd + (platform.billedCostUsd ?? 0),
      platform,
    });
  }

  const dates = contributions.size ? [...days.keys()].sort() : [];
  return {
    daily: dates.length
      ? eachDate(dates[0], dates.at(-1)!).map((date) => days.get(date) ?? emptyDay(date))
      : dataset.daily,
    contributions: Object.fromEntries(contributions),
    withheldDates: withheldDates.sort(),
  };
}

function collectContributions(dataset: CombinedUsageInput): Map<string, PlatformDailyContribution> {
  const contributions = new Map<string, PlatformDailyContribution>();
  if (!dataset.platform) return contributions;

  const { from, to } = dataset.dateRange;
  function contributionFor(date: string): PlatformDailyContribution {
    const existing = contributions.get(date);
    if (existing) return existing;
    const created: PlatformDailyContribution = {
      ...emptyTokenContribution(),
      models: Object.create(null),
    };
    contributions.set(date, created);
    return created;
  }

  for (const row of dataset.platform.activity) {
    if (!TOKEN_CAPABILITIES.has(row.capability) || !clampDate(row.date, from, to)) continue;
    const measures = platformTokenMeasures(row.metrics);
    if (
      [measures.total, measures.input, measures.output, measures.cached, measures.reasoning].every(
        (value) => value === undefined,
      )
    )
      continue;

    const contribution = contributionFor(row.date);
    const breakdown = {
      totalTokens: measures.total ?? 0,
      inputTokens: measures.input ?? 0,
      cachedInputTokens: measures.cached ?? 0,
      outputTokens: measures.output ?? 0,
      reasoningOutputTokens: measures.reasoning ?? 0,
    };
    const { model, serviceTier } = platformReportDimensions(row.dimensions);
    const mode = row.dimensions.batch ? "batch" : serviceTier;
    const key = model && resolveModelAt(MODEL_CATALOG, model, row.date);
    const dimensions: PlatformContributionDimensions = (contribution.dimensions ??= {
      models: Object.create(null),
      serviceTiers: [],
    });
    const modelContribution = key
      ? (dimensions.models[key] ??= emptyModelContribution())
      : (dimensions.unreportedModel ??= emptyModelContribution());

    addTokenContribution(contribution, breakdown, measures);
    addTokenContribution(modelContribution, breakdown, measures);
    addServiceTier(dimensions.serviceTiers, mode, breakdown, measures);
    addServiceTier(modelContribution.serviceTiers, mode, breakdown, measures);
    if (key) contribution.models[key] = modelContribution.breakdown;
  }

  for (const { currency, date, amount } of dataset.platform.costs) {
    if (currency.toUpperCase() !== "USD" || !clampDate(date, from, to)) continue;
    const contribution = contributionFor(date);
    contribution.billedCostUsd = (contribution.billedCostUsd ?? 0) + amount;
  }
  return contributions;
}

function emptyTokenContribution(): PlatformTokenContribution {
  return {
    breakdown: { ...ZERO_BREAKDOWN },
    cacheRateInputTokens: 0,
    cachedInputTokensForRate: 0,
    reasoningMetricOutputTokens: 0,
    reasoningOutputTokensForRate: 0,
  };
}

function emptyModelContribution(): PlatformModelContribution {
  return { ...emptyTokenContribution(), serviceTiers: [] };
}

function addTokenContribution(
  contribution: PlatformTokenContribution,
  breakdown: TokenBreakdown,
  measures: PlatformTokenMeasures,
): void {
  contribution.breakdown = addBreakdown(contribution.breakdown, breakdown);
  contribution.cacheRateInputTokens += measures.cacheInput ?? 0;
  contribution.cachedInputTokensForRate += measures.cacheHits ?? 0;
  contribution.reasoningMetricOutputTokens += measures.reasoningMetricOutput ?? 0;
  contribution.reasoningOutputTokensForRate += measures.reasoningForRate ?? 0;
}

function addServiceTier(
  tiers: PlatformServiceTierContribution[],
  serviceTier: string | undefined,
  breakdown: TokenBreakdown,
  measures: PlatformTokenMeasures,
): void {
  let tier = tiers.find((item) => item.serviceTier === serviceTier);
  if (!tier) {
    tier = { serviceTier, ...emptyTokenContribution() };
    tiers.push(tier);
  }
  addTokenContribution(tier, breakdown, measures);
}

function sourceHomeKey(homePath: string): string {
  const path = homePath.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(path) ? path.toLowerCase() : path;
}

function potentiallyOverlappingDates(dataset: CombinedUsageInput): Set<string> {
  const dates = new Set<string>();
  const chatGptPaths = new Map<string, boolean>();
  const apiKeyPaths = new Set<string>();
  const authentication = dataset.authentication?.homes ?? [];
  for (const home of authentication) {
    const path = sourceHomeKey(home.homePath);
    chatGptPaths.set(path, chatGptPaths.get(path) !== false && home.mode === "chatgpt");
    if (home.mode === "api-key") apiKeyPaths.add(path);
  }

  const chatGptLabels = new Map<string, boolean>();
  const homes = [
    ...dataset.codexHomes,
    ...authentication.map(({ homePath: path, homeLabel: label }) => ({ path, label })),
  ];
  for (const { path, label } of homes) {
    chatGptLabels.set(
      label,
      chatGptLabels.get(label) !== false && chatGptPaths.get(sourceHomeKey(path)) === true,
    );
  }

  const eventTotals = new Map<string, number>();
  for (const event of dataset.local.events ?? []) {
    if (event.breakdown.totalTokens <= 0) continue;
    eventTotals.set(event.date, (eventTotals.get(event.date) ?? 0) + event.breakdown.totalTokens);
    const home = sourceHomeKey(event.homePath);
    // Recorded ChatGPT plan snapshots can identify archived events whose home credentials are unavailable
    if (
      chatGptPaths.get(home) ||
      (!apiKeyPaths.has(home) && CHATGPT_PLANS.has(event.planType?.toLowerCase() ?? ""))
    )
      continue;

    // Platform rows use UTC dates and Codex rows use the configured report date
    dates.add(event.date);
    const stamp = Date.parse(event.timestamp);
    if (Number.isFinite(stamp) && /(?:z|[+-]\d{2}:?\d{2})$/i.test(event.timestamp))
      dates.add(new Date(stamp).toISOString().slice(0, 10));
    else addPossibleUtcDates(dates, event.date, dataset.timezone);
  }

  for (const day of dataset.daily) {
    if (
      day.localTokens.totalTokens <= 0 ||
      eventTotals.get(day.date) === day.localTokens.totalTokens
    )
      continue;

    // Older portable data can retain per-home counts without retaining the contributing events
    const recordedHomes = Object.entries(day.homes).filter(([, value]) => value > 0);
    const scopedTotal = recordedHomes.reduce(
      (sum, [label, value]) => sum + (chatGptLabels.get(label) ? value : 0),
      0,
    );
    const allHomeTotal = recordedHomes.reduce((sum, [, value]) => sum + value, 0);
    if (scopedTotal !== day.localTokens.totalTokens || scopedTotal !== allHomeTotal)
      addPossibleUtcDates(dates, day.date, dataset.timezone);
  }
  return dates;
}

function addPossibleUtcDates(dates: Set<string>, date: string, timezone: string): void {
  dates.add(date);
  const midnight = Date.parse(`${date}T00:00:00Z`);
  for (const offset of [-DAY_MS, DAY_MS]) {
    const start = new Date(midnight + offset).toISOString();
    const end = new Date(midnight + offset + DAY_MS - 1).toISOString();
    if (dateKey(start, timezone) <= date && dateKey(end, timezone) >= date)
      dates.add(start.slice(0, 10));
  }
}

function emptyDay(date: string): DailyUsage {
  return {
    date,
    totalTokens: 0,
    localTokens: { ...ZERO_BREAKDOWN },
    unattributedTokens: 0,
    sourceTotal: "local",
    models: {},
    modelUsage: [],
    reasoningEfforts: {},
    homes: {},
    knownLocalCostUsd: 0,
    cacheSavingsUsd: 0,
    estimatedUnattributedCostUsd: 0,
    estimatedCostUsd: 0,
  };
}
