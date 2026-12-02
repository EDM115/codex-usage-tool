import { expect, test } from "bun:test";

import { buildCombinedPlatformUsage } from "../src/platform-combined";
import {
  dayStart,
  summarizePlatformActivity,
  type PlatformActivityRow,
  type PlatformAnalytics,
  type PlatformCostRow,
} from "../src/platform-data";
import type { DailyUsage, TokenEvent, UsageDataset } from "../src/types";
import { ZERO_BREAKDOWN } from "../src/util";

const FIRST = "2026-11-25";
const SECOND = "2026-11-26";
const THIRD = "2026-11-27";

function day(
  date: string,
  totalTokens: number,
  homes: Record<string, number>,
  cost = 0,
): DailyUsage {
  return {
    date,
    totalTokens,
    localTokens: { ...ZERO_BREAKDOWN, totalTokens, inputTokens: totalTokens },
    unattributedTokens: 0,
    sourceTotal: "local",
    models: {},
    modelUsage: [],
    reasoningEfforts: {},
    homes,
    knownLocalCostUsd: cost,
    cacheSavingsUsd: 0,
    estimatedUnattributedCostUsd: 0,
    estimatedCostUsd: cost,
  };
}

function activity(
  date: string,
  capability: PlatformActivityRow["capability"],
  metrics: PlatformActivityRow["metrics"],
  model?: string,
  dimensions?: Omit<PlatformActivityRow["dimensions"], "model">,
): PlatformActivityRow {
  return { date, capability, dimensions: { ...dimensions, model }, metrics };
}

function platform(activity: PlatformActivityRow[], costs: PlatformCostRow[]): PlatformAnalytics {
  return {
    available: true,
    status: "available",
    from: FIRST,
    to: THIRD,
    activity,
    costs,
    coverage: [],
    issues: [],
  };
}

function fixture(
  daily: DailyUsage[],
  platform: PlatformAnalytics,
  events?: TokenEvent[],
  timezone = "Europe/Paris",
) {
  const knownHomes: NonNullable<UsageDataset["authentication"]>["homes"] = [
    { homePath: "chat-home", homeLabel: "ChatGPT", mode: "chatgpt" },
    { homePath: "key-home", homeLabel: "API", mode: "api-key" },
  ];
  return {
    daily,
    platform,
    local: { events },
    timezone,
    dateRange: { from: null, to: null },
    codexHomes: knownHomes.map(({ homePath: path, homeLabel: label }) => ({ path, label })),
    authentication: { homes: knownHomes, diagnostics: [] },
  };
}

function event(date: string, timestamp: string, totalTokens: number, homePath: string): TokenEvent {
  return {
    eventId: timestamp,
    threadId: "fixture",
    rolloutPath: "fixture.jsonl",
    homePath,
    homeLabel: "fixture",
    timestamp,
    date,
    model: "gpt-4o",
    breakdown: { ...ZERO_BREAKDOWN, totalTokens },
  };
}

test("projects recorded tokens and billed USD into charts with weighted cache evidence and unchanged Codex attribution", () => {
  const original = day(FIRST, 70, { ChatGPT: 70 }, 5);
  const dataset = fixture(
    [original],
    platform(
      [
        activity(
          FIRST,
          "completions",
          {
            input_tokens: 200,
            input_cached_tokens: 50,
            output_tokens: 20,
            output_reasoning_tokens: 7,
          },
          "GPT-5.6",
        ),
        activity(
          FIRST,
          "completions",
          { total_tokens: 43, input_tokens: 40, output_tokens: 3 },
          "gpt-5.6-sol",
        ),
        activity(
          FIRST,
          "completions",
          { input_tokens: 10, input_cached_tokens: 8, output_tokens: 5 },
          "gpt-4.1",
        ),
        activity(FIRST, "completions", { output_reasoning_tokens: 4 }),
        activity(FIRST, "embeddings", { input_tokens: 32 }, "text-embedding-3-small"),
        activity(FIRST, "moderations", { input_tokens: 4 }),
        activity(FIRST, "decisions", { input_tokens: 200, output_tokens: 20 }, "gpt-6-luna"),
        activity(FIRST, "images", { images: 4, input_tokens: 100 }, "gpt-image-1"),
        activity(FIRST, "audio_transcriptions", { seconds: 100 }),
      ],
      [
        { date: FIRST, amount: 2, currency: "usd" },
        { date: FIRST, amount: -0.75, currency: "USD" },
        { date: FIRST, amount: 4000, currency: "JPY" },
      ],
    ),
  );
  const before = structuredClone(dataset);

  const combined = buildCombinedPlatformUsage(dataset);
  expect(combined.withheldDates).toEqual([]);
  expect(combined.daily[0]).toMatchObject({
    totalTokens: 384,
    estimatedCostUsd: 6.25,
    localTokens: original.localTokens,
    models: original.models,
    modelUsage: original.modelUsage,
    knownLocalCostUsd: 5,
  });
  expect(combined.daily[0]?.platform).toBe(combined.contributions[FIRST]);
  expect(combined.contributions[FIRST]).toMatchObject({
    breakdown: {
      totalTokens: 314,
      inputTokens: 286,
      cachedInputTokens: 58,
      outputTokens: 28,
      reasoningOutputTokens: 11,
    },
    billedCostUsd: 1.25,
    cachedInputTokensForRate: 58,
    cacheRateInputTokens: 210,
    reasoningMetricOutputTokens: 20,
    reasoningOutputTokensForRate: 7,
    models: {
      "gpt-5.6-sol": { totalTokens: 263 },
      "gpt-4.1": { totalTokens: 15 },
      "text-embedding-3-small": { totalTokens: 32 },
    },
  });
  expect(Object.keys(combined.contributions[FIRST]!.models).sort()).toEqual([
    "gpt-4.1",
    "gpt-5.6-sol",
    "text-embedding-3-small",
  ]);
  expect(dataset).toEqual(before);
});

test("withholds both date labels for potentially shared API-key events near UTC midnight", () => {
  const firstDay = day(FIRST, 100, { ChatGPT: 100 });
  const secondDay = day(SECOND, 12, { API: 12 });
  const dataset = fixture(
    [firstDay, secondDay],
    platform(
      [
        activity(FIRST, "completions", { input_tokens: 20 }),
        activity(SECOND, "completions", { input_tokens: 30 }),
        activity(THIRD, "completions", { input_tokens: 40 }),
      ],
      [
        { date: FIRST, currency: "USD", amount: 1 },
        { date: THIRD, currency: "USD", amount: 3 },
      ],
    ),
    [
      event(SECOND, `${FIRST}T23:12:34Z`, 12, "key-home"),
      event(FIRST, `${FIRST}T13:00:00Z`, 100, "chat-home"),
    ],
  );

  const combined = buildCombinedPlatformUsage(dataset);
  expect(combined.withheldDates).toEqual([FIRST, SECOND]);
  expect(combined.daily.slice(0, 2)).toEqual([firstDay, secondDay]);
  expect(combined.daily[2]).toMatchObject({
    date: THIRD,
    totalTokens: 40,
    estimatedCostUsd: 3,
    localTokens: ZERO_BREAKDOWN,
  });
  expect(Object.keys(combined.contributions)).toEqual([THIRD]);
});

test("checks unexplained archived totals across adjacent UTC dates and accepts independently scoped ChatGPT homes", () => {
  const firstDay = day(FIRST, 25, { ChatGPT: 25 });
  const thirdDay = day(THIRD, 21, { Missing: 21 });
  const dataset = fixture(
    [firstDay, thirdDay],
    platform(
      [
        activity(FIRST, "completions", { input_tokens: 20 }),
        activity(SECOND, "completions", { input_tokens: 30 }),
        activity(THIRD, "completions", { input_tokens: 40 }),
      ],
      [],
    ),
    [event(THIRD, `${THIRD}T12:00:00Z`, 10, "chat-home")],
  );

  const { daily, withheldDates } = buildCombinedPlatformUsage(dataset);
  expect(withheldDates).toEqual([SECOND, THIRD]);
  expect(daily.map(({ date, totalTokens }) => [date, totalTokens])).toEqual([
    [FIRST, 45],
    [SECOND, 0],
    [THIRD, 21],
  ]);
});

test("uses a recorded ChatGPT plan for archived events without overriding an API-key home", () => {
  const days = [day(FIRST, 100, { Archive: 100 }), day(SECOND, 12, { API: 12 })];
  const saved = platform(
    [
      activity(FIRST, "completions", { input_tokens: 20 }),
      activity(SECOND, "completions", { input_tokens: 30 }),
    ],
    [],
  );
  const dataset = fixture(days, saved, [
    { ...event(FIRST, `${FIRST}T12:00:00Z`, 100, "archive"), planType: "pro" },
    { ...event(SECOND, `${SECOND}T12:00:00Z`, 12, "key-home"), planType: "pro" },
  ]);
  const combined = buildCombinedPlatformUsage(dataset);
  expect(combined.daily[0]?.totalTokens).toBe(120);
  expect(combined.withheldDates).toEqual([SECOND]);
});

test("keeps Platform-only usage and known zero USD spend inside the selected dates", () => {
  const dataset = fixture(
    [],
    platform(
      [
        activity(FIRST, "completions", { input_tokens: 20 }),
        activity(SECOND, "completions", {
          input_tokens: 60,
          output_tokens: 5,
          input_cached_tokens: 0,
        }),
        activity(THIRD, "completions", { num_model_requests: 40 }),
      ],
      [
        { date: SECOND, currency: "USD", amount: 0 },
        { date: THIRD, currency: "GBP", amount: 2 },
      ],
    ),
  );
  const contribution = buildCombinedPlatformUsage({
    ...dataset,
    dateRange: { from: SECOND, to: THIRD },
  });

  expect(
    contribution.daily.map(({ date, totalTokens, estimatedCostUsd }) => ({
      date,
      totalTokens,
      estimatedCostUsd,
    })),
  ).toEqual([{ date: SECOND, totalTokens: 65, estimatedCostUsd: 0 }]);
  expect(contribution.contributions[SECOND]).toMatchObject({
    billedCostUsd: 0,
    cachedInputTokensForRate: 0,
    cacheRateInputTokens: 60,
  });
  expect(contribution.contributions[SECOND]?.reasoningMetricOutputTokens).toBe(0);
});

test("counts a private model's activity without exposing its identifier in the projected models", () => {
  const dataset = fixture(
    [],
    platform(
      [
        activity(FIRST, "completions", { input_tokens: 11 }, "model-12345678901234567890"),
        activity(FIRST, "completions", { input_tokens: 13 }, "ft:gpt-4o:12345678901234567890"),
      ],
      [],
    ),
  );

  const projection = buildCombinedPlatformUsage(dataset);
  expect(projection.daily[0]?.totalTokens).toBe(24);
  expect(projection.contributions[FIRST]?.models).toMatchObject({
    "fine-tuned/gpt-4o": { totalTokens: 13 },
  });
  expect(JSON.stringify(projection)).not.toContain("12345678901234567890");
});

test("projects reported tiers and weighted reasoning and cache coverage for named and unreported models", () => {
  const dataset = fixture(
    [],
    platform(
      [
        activity(
          FIRST,
          "completions",
          {
            input_tokens: 100,
            input_cached_tokens: 0,
            output_tokens: 20,
            output_reasoning_tokens: 7,
          },
          "GPT-5.6",
          { serviceTier: "priority", project: "proj-private-value", apiSource: "responses" },
        ),
        activity(
          FIRST,
          "completions",
          { input_tokens: 40, output_tokens: 10, output_reasoning_tokens: 0 },
          "gpt-5.6-sol",
          { serviceTier: "priority" },
        ),
        activity(
          FIRST,
          "completions",
          {
            input_tokens: 12,
            input_cached_tokens: 20,
            output_tokens: 2,
            output_reasoning_tokens: 3,
          },
          "gpt-5.6-sol",
          { serviceTier: "tier-01234567890123456789", batch: true },
        ),
        activity(
          FIRST,
          "completions",
          { input_tokens: 5, input_cached_tokens: 2, output_tokens: 4 },
          "model-12345678901234567890",
          { serviceTier: "priority" },
        ),
        activity(FIRST, "embeddings", { input_tokens: 11 }),
      ],
      [
        { date: FIRST, amount: 5, currency: "USD" },
        { date: SECOND, amount: 2, currency: "USD" },
      ],
    ),
  );

  const { contributions } = buildCombinedPlatformUsage(dataset);
  const dimensions = contributions[FIRST]?.dimensions;
  expect(dimensions?.models["gpt-5.6-sol"]).toMatchObject({
    breakdown: { totalTokens: 184, cachedInputTokens: 20, reasoningOutputTokens: 10 },
    cacheRateInputTokens: 100,
    cachedInputTokensForRate: 0,
    reasoningMetricOutputTokens: 30,
    reasoningOutputTokensForRate: 7,
    serviceTiers: [
      { serviceTier: "priority", breakdown: { totalTokens: 170 } },
      { serviceTier: "batch", breakdown: { totalTokens: 14 } },
    ],
  });
  expect(dimensions?.unreportedModel).toMatchObject({
    breakdown: { totalTokens: 20 },
    cacheRateInputTokens: 5,
    cachedInputTokensForRate: 2,
    reasoningMetricOutputTokens: 0,
  });
  expect(dimensions?.serviceTiers).toMatchObject([
    { serviceTier: "priority", breakdown: { totalTokens: 179 } },
    { serviceTier: "batch", breakdown: { totalTokens: 14 } },
    { breakdown: { totalTokens: 11 } },
  ]);
  expect(dimensions?.serviceTiers[2]?.serviceTier).toBeUndefined();
  const serialized = JSON.stringify(dimensions);
  for (const value of [
    "proj-private-value",
    "responses",
    "12345678901234567890",
    "01234567890123456789",
    "billedCostUsd",
  ])
    expect(serialized).not.toContain(value);
  expect(contributions[FIRST]?.billedCostUsd).toBe(5);
  expect(contributions[SECOND]?.dimensions).toBeUndefined();
});

test("keeps invalid reasoning and cache pairs out of model coverage after aggregating minutes", () => {
  const timestamp = dayStart(FIRST);
  const dimensions = { model: "gpt-4.1", serviceTier: "default" };
  const rows = summarizePlatformActivity(FIRST, "completions", [
    {
      timestamp,
      dimensions,
      metrics: {
        input_tokens: 100,
        input_cached_tokens: 0,
        output_tokens: 20,
        output_reasoning_tokens: 0,
      },
    },
    {
      timestamp: timestamp + 60,
      dimensions,
      metrics: {
        input_tokens: 10,
        input_cached_tokens: 20,
        output_tokens: 10,
        output_reasoning_tokens: 20,
      },
    },
    {
      timestamp: timestamp + 120,
      dimensions,
      metrics: {
        input_tokens: 100,
        input_cached_tokens: -10,
        output_tokens: 30,
        output_reasoning_tokens: -5,
      },
    },
    {
      timestamp: timestamp + 180,
      dimensions,
      metrics: {
        input_tokens: 50,
        input_cached_tokens: 10,
        output_tokens: 20,
        output_reasoning_tokens: 5,
      },
    },
  ]);
  const { contributions } = buildCombinedPlatformUsage(fixture([], platform(rows, [])));
  const expected = {
    breakdown: {
      inputTokens: 260,
      cachedInputTokens: 20,
      outputTokens: 80,
      reasoningOutputTokens: 20,
    },
    cacheRateInputTokens: 150,
    cachedInputTokensForRate: 10,
    reasoningMetricOutputTokens: 40,
    reasoningOutputTokensForRate: 5,
  };
  expect(contributions[FIRST]).toMatchObject(expected);
  expect(contributions[FIRST]?.dimensions?.models["gpt-4.1"]).toMatchObject(expected);
});
