import { expect, test } from "bun:test";

import type { PlatformActivityRow, PlatformAnalytics } from "../src/platform-data";
import type { ModelCatalog } from "../src/model-catalog";
import { renderObservationCards, renderObservationSvg } from "../src/report-observations";
import {
  platformReportRuntimeSource,
  platformSeries,
  platformViews,
  summarizePlatformForReport,
} from "../src/report-platform";
import { EDM115_THEME } from "../src/theme";

const MONDAY = "2026-11-23";
const TUESDAY = "2026-11-24";
const WEDNESDAY = "2026-11-25";

function activity(
  date: string,
  capability: PlatformActivityRow["capability"],
  metrics: PlatformActivityRow["metrics"],
  dimensions: PlatformActivityRow["dimensions"] = {},
): PlatformActivityRow {
  return { date, capability, metrics, dimensions };
}

function analytics(
  rows: PlatformActivityRow[],
  costs: PlatformAnalytics["costs"] = [],
): PlatformAnalytics {
  return {
    from: MONDAY,
    to: WEDNESDAY,
    status: "available",
    available: true,
    activity: rows,
    costs,
    coverage: [],
    issues: [],
  };
}

test("Platform cache hit rate weights observed cache pairs in daily, weekly, and running views", () => {
  const platform = summarizePlatformForReport(
    analytics([
      activity(MONDAY, "completions", {
        input_tokens: 100,
        input_cached_tokens: 50,
        input_cache_write_tokens: 25,
        output_tokens: 40,
      }),
      activity(MONDAY, "completions", {
        input_tokens: 300,
        input_cached_tokens: 30,
        output_tokens: 30,
      }),
      activity(MONDAY, "completions", {
        input_tokens: 500,
        output_text_tokens: 10,
        output_audio_tokens: 5,
      }),
      activity(MONDAY, "completions", { input_tokens: 5, input_cached_tokens: 6 }),
      activity(TUESDAY, "completions", {
        input_tokens: 100,
        input_cached_tokens: 0,
        output_tokens: 10,
      }),
      activity(WEDNESDAY, "completions", { input_tokens: 200 }),
    ]),
  );
  const chart = (name: string, mode: "daily" | "weekly" | "cumulative" = "daily") =>
    platformSeries(platform, "", "", mode).find((item) => item.name === `platform-${name}`)!;
  expect(chart("cache-hit-rate").points).toMatchObject([
    { date: MONDAY, value: 20 },
    { date: TUESDAY, value: 0 },
  ]);
  expect(chart("cache-hit-rate", "weekly").points).toMatchObject([{ date: MONDAY, value: 16 }]);
  expect(chart("cache-hit-rate", "cumulative").points).toMatchObject([
    { date: MONDAY, value: 20 },
    { date: TUESDAY, value: 16 },
  ]);
  expect(chart("cache-hit-rate").summary).toBe("16% across 500 measured input tokens");
  expect(
    platformSeries(platform, MONDAY, WEDNESDAY).find(
      ({ name }) => name === "platform-cache-hit-rate",
    )?.periodRange,
  ).toEqual({ from: MONDAY, to: WEDNESDAY });
  expect(chart("input-tokens").points.map(({ value }) => value)).toEqual([905, 100, 200]);
  expect(chart("output-tokens").points.map(({ value }) => value)).toEqual([85, 10]);
  expect(chart("cached-tokens").points.map(({ value }) => value)).toEqual([86, 0]);
  expect(chart("cache-write-tokens").points[0].value).toBe(25);
  expect(chart("tokens").points.map(({ value }) => value)).toEqual([990, 110, 200]);
});

test("Platform capability charts keep distinct measures and signed costs per currency", () => {
  const charts = platformSeries(
    analytics(
      [
        activity(MONDAY, "completions", {
          num_model_requests: 1,
          num_requests: 8,
          total_tokens: 35,
          input_tokens: 20,
          output_tokens: 5,
          reasoning_tokens: 9,
          output_reasoning_tokens: 4,
        }),
        activity(
          MONDAY,
          "embeddings",
          { num_model_requests: 2, input_tokens: 240 },
          { model: "text-embedding-3-small" },
        ),
        activity(MONDAY, "web_searches", { num_model_requests: 3, num_requests: 6 }),
        activity(MONDAY, "hosted_containers", {
          num_containers: 2,
          num_container_requests: 3,
          duration_minutes: 4,
          duration_hours: 5,
        }),
        activity(MONDAY, "audio_transcriptions", { seconds: 45, num_model_requests: 8 }),
      ],
      [
        { date: MONDAY, amount: 1, currency: "USD" },
        { date: TUESDAY, amount: -2, currency: "USD" },
        { date: TUESDAY, amount: 3, currency: "EUR" },
      ],
    ),
    "",
    "",
    "weekly",
  );
  expect(Object.fromEntries(charts.map(({ name, points }) => [name, points[0].value]))).toEqual({
    "platform-requests": 1,
    "platform-tokens": 35,
    "platform-input-tokens": 20,
    "platform-output-tokens": 5,
    "platform-reasoning-tokens": 4,
    "platform-embedding-requests": 2,
    "platform-embedding-tokens": 240,
    "platform-embedding-model-tokens-1-text-embedding-3-small": 240,
    "platform-web-searches": 6,
    "platform-web-search-model-requests": 3,
    "platform-hosted-containers": 2,
    "platform-hosted-container-requests": 3,
    "platform-hosted-container-duration": 240,
    "platform-transcription-duration": 45,
    "platform-cost-usd": -1,
    "platform-cost-eur": 3,
  });
});

test("Platform points price endpoint-specific usage and keep the billing basis across time modes", () => {
  const platform = summarizePlatformForReport(
    analytics(
      [
        activity(MONDAY, "web_searches", { num_requests: 6, num_model_requests: 3 }),
        activity(TUESDAY, "web_searches", { num_requests: 4, num_model_requests: 2 }),
        activity(MONDAY, "file_searches", { num_requests: 4 }),
        activity(MONDAY, "moderations", { input_tokens: 800, num_model_requests: 2 }),
        activity(
          MONDAY,
          "decisions",
          {
            input_tokens: 1_000_000,
            input_cached_tokens: 100_000,
            input_cache_write_30m_tokens: 200_000,
            output_tokens: 100_000,
            num_model_requests: 10,
          },
          { model: "gpt-6-luna", serviceTier: "default" },
        ),
        activity(
          MONDAY,
          "images",
          { images: 4, num_model_requests: 2 },
          { model: "gpt-image-2.6-flare" },
        ),
        activity(MONDAY, "audio_speeches", { characters: 1_000 }, { model: "tts-1" }),
        activity(MONDAY, "audio_speeches", { characters: 1_000 }, { model: "gpt-4o-mini-tts" }),
        activity(
          MONDAY,
          "audio_transcriptions",
          { seconds: 45, num_model_requests: 8 },
          { model: "whisper-1" },
        ),
        activity(MONDAY, "code_interpreter_sessions", { num_sessions: 6 }),
        activity(MONDAY, "hosted_containers", {
          num_containers: 2,
          num_container_requests: 3,
          duration_minutes: 4,
        }),
      ],
      [{ date: MONDAY, amount: 25.123456, currency: "USD" }],
    ),
  );
  const charts = (mode: "daily" | "weekly" | "cumulative") =>
    platformSeries(platform, "", "", mode);
  const detail = (name: string, mode: "daily" | "weekly" | "cumulative" = "daily") =>
    charts(mode)
      .find((chart) => chart.name === `platform-${name}`)!
      .points.at(-1)!.detail;
  expect(detail("web-searches")).toContain("Estimated web search call fees · 0.04 USD");
  for (const mode of ["weekly", "cumulative"] as const) {
    expect(detail("web-search-model-requests", mode)).toContain(
      "Estimated web search call fees · 0.10 USD (standard tool rate; model tokens separate)",
    );
  }
  expect(detail("file-searches")).toContain(
    "Estimated file search call fees · 0.01 USD (Responses API rate; storage separate)",
  );
  expect(detail("moderation-tokens")).toContain("Moderation cost · 0.00 USD");
  for (const view of ["decision-requests", "decision-tokens"]) {
    expect(detail(view)).toContain(
      "Estimated token cost · 0.096 USD (Decisions input rates, short context assumed",
    );
  }
  expect(detail("audio-speech-characters")).toContain(
    "Estimated speech cost · 0.015 USD (published character rates, partial)",
  );
  expect(detail("transcription-duration")).toContain(
    "Estimated transcription cost · 0.0045 USD (published per-minute estimates)",
  );
  const transcription = charts("daily").find(
    (chart) => chart.name === "platform-transcription-duration",
  )!;
  expect(renderObservationSvg(transcription, EDM115_THEME, "area", true)).toContain(
    "Estimated transcription cost · 0.00 USD",
  );
  expect(renderObservationSvg(transcription, EDM115_THEME)).toContain(
    "Estimated transcription cost · 0.0045 USD",
  );
  expect(detail("images")).toContain("Estimated image cost · unavailable for image counts alone");
  for (const view of [
    "code-interpreter-sessions",
    "hosted-containers",
    "hosted-container-duration",
  ]) {
    expect(detail(view)).toContain("billable session duration and memory tier unavailable");
  }
  const billed = charts("daily").find((chart) => chart.name === "platform-cost-usd");
  expect(billed?.points[0].value).toBe(25.123456);
  expect(billed?.points[0].detail).not.toContain("Estimated");
  const browserSeries = new Function(
    `${platformReportRuntimeSource()}; return platformSeries;`,
  )() as typeof platformSeries;
  expect(browserSeries(platform, "", "", "weekly")).toEqual(charts("weekly"));
});

test("report-ready Platform data retains public breakdowns with stable bounded chart names", () => {
  const scope = "a".repeat(20);
  const fineTune = "b".repeat(20);
  const rows = Array.from({ length: 10 }, (_, index) =>
    activity(
      index % 2 ? MONDAY : TUESDAY,
      "completions",
      { input_tokens: 1 + index, num_model_requests: index + 1 },
      { model: `gpt-model-${index}` },
    ),
  );
  rows.push(
    activity(
      MONDAY,
      "completions",
      { input_tokens: 100, num_model_requests: 2 },
      {
        model: `ft:gpt-5:${fineTune}`,
        serviceTier: "default",
        apiSource: "unlabeled",
        project: "proj-example",
        user: "user-example",
        apiKey: "sk-example",
        vectorStore: "vs-example",
      },
    ),
  );
  const raw = { ...analytics(rows), scope };
  const platform = summarizePlatformForReport(raw);
  expect(JSON.stringify(platform)).not.toMatch(
    new RegExp(`proj-example|user-example|sk-example|vs-example|${scope}|${fineTune}`),
  );
  expect(platform.activity.at(-1)?.dimensions).toEqual({
    model: "fine-tuned/gpt-5",
    serviceTier: "default",
    apiSource: "unlabeled",
  });
  const charts = platformSeries(platform);
  const models = charts.filter(({ view }) => view === "platform-model-tokens");
  expect(models).toHaveLength(9);
  expect(models[0]).toMatchObject({ title: "Tokens by model · gpt-5 (fine-tuned)" });
  expect(models.at(-1)?.points.reduce((sum, { value }) => sum + value, 0)).toBe(6);
  expect(
    platformSeries(platform, TUESDAY, TUESDAY)
      .filter(({ view }) => view === "platform-model-tokens")
      .every(({ name }) => models.some((chart) => chart.name === name)),
  ).toBe(true);
  expect(platformViews(platform).map(({ name }) => name)).toEqual([
    ...new Set(charts.map(({ view }) => view)),
  ]);
  const browserSeries = new Function(
    `${platformReportRuntimeSource()}; return platformSeries;`,
  )() as typeof platformSeries;
  expect(browserSeries(platform)).toEqual(charts);
  expect(browserSeries(platform, TUESDAY, TUESDAY, "weekly", "platform-model-tokens")).toEqual(
    platformSeries(platform, TUESDAY, TUESDAY, "weekly").filter(
      ({ view }) => view === "platform-model-tokens",
    ),
  );
  const chartValues = (series: ReturnType<typeof platformSeries>) =>
    series.map(({ name, points }) => ({
      name,
      points: points.map(({ date, value }) => ({ date, value })),
    }));
  expect(chartValues(platformSeries(raw))).toEqual(chartValues(charts));
});

test("model point hovers keep cache pairs and estimated costs within the selected group and period", () => {
  const catalog: ModelCatalog = {
    models: [],
    aliases: [],
    pricing: new Map([
      [
        "gpt-example",
        [
          {
            model: "gpt-example",
            source: "fixture",
            effectiveFrom: MONDAY,
            inputPerMillion: 2,
            cachedInputPerMillion: 1,
            cacheWritePerMillion: 4,
            cacheWrite12hPerMillion: 8,
            outputPerMillion: 10,
          },
        ],
      ],
    ]),
  };
  const platform = summarizePlatformForReport(
    analytics(
      [
        activity(
          MONDAY,
          "completions",
          {
            input_tokens: 100_000,
            input_cached_tokens: 30_000,
            input_cache_write_30m_tokens: 10_000,
            input_cache_write_12h_tokens: 20_000,
            output_tokens: 10_000,
            num_model_requests: 3,
          },
          { model: "gpt-example", serviceTier: "default" },
        ),
        activity(
          MONDAY,
          "completions",
          { input_tokens: 100_000, output_tokens: 10_000, num_model_requests: 2 },
          { model: "gpt-example" },
        ),
        activity(
          TUESDAY,
          "completions",
          {
            input_tokens: 300_000,
            input_cached_tokens: 10_000,
            input_cache_write_tokens: 0,
            output_tokens: 10_000,
            num_model_requests: 1,
          },
          { model: "gpt-example", serviceTier: "incentivized-tier" },
        ),
        activity(
          MONDAY,
          "completions",
          {
            input_tokens: 900_000,
            input_cached_tokens: 0,
            output_tokens: 10_000,
            num_model_requests: 10,
          },
          { model: "gpt-other", serviceTier: "default" },
        ),
      ],
      [{ date: MONDAY, amount: 99.999, currency: "USD" }],
    ),
    catalog,
  );
  const chart = (mode: "daily" | "weekly" | "cumulative") =>
    platformSeries(platform, "", "", mode).find(
      ({ title }) => title === "Tokens by model · gpt-example",
    )!;
  expect(chart("daily").points[0].detail).toContain(
    "Input tokens · 200,000\nOutput tokens · 20,000\nRequests · 5",
  );
  expect(chart("daily").points[0].detail).toContain(
    "Cache hit rate · 30% (30,000 / 100,000 measured input tokens)",
  );
  expect(chart("daily").points[0].detail).toContain(
    "Estimated token cost · 0.41 USD (catalog rates, partial)",
  );
  expect(chart("daily").points[1].detail).toContain(
    "Estimated token cost · 0.69 USD (catalog rates)",
  );
  expect(chart("daily").points[1].detail).toContain("Complimentary tokens · 310,000 at 0.00 USD");
  expect(chart("daily").points[0].detail).not.toContain("99.999");
  for (const point of [chart("weekly").points[0], chart("cumulative").points[1]]) {
    expect(point.detail).toContain("Cache hit rate · 10% (40,000 / 400,000 measured input tokens)");
    expect(point.detail).toContain("Estimated token cost · 1.10 USD (catalog rates, partial)");
    expect(point.detail).toContain("Estimated token charge after incentive · 0.41 USD (partial)");
  }
  const browserSeries = new Function(
    `${platformReportRuntimeSource()}; return platformSeries;`,
  )() as typeof platformSeries;
  expect(browserSeries(platform, "", "", "weekly")).toEqual(
    platformSeries(platform, "", "", "weekly"),
  );
});

test("point estimates price mixed image input and sub-cent embedding usage with the bundled rates", () => {
  const rows = summarizePlatformForReport(
    analytics([
      activity(
        MONDAY,
        "completions",
        {
          input_tokens: 39,
          input_cached_tokens: 7,
          input_image_tokens: 20,
          input_cached_image_tokens: 5,
          output_tokens: 14_115,
          output_image_tokens: 14_115,
          num_model_requests: 1,
        },
        { model: "gpt-image-2.6-sunburst", serviceTier: "default" },
      ),
      activity(MONDAY, "embeddings", { input_tokens: 100 }, { model: "text-embedding-3-small" }),
    ]),
  );
  const charts = platformSeries(rows);
  const image = charts.find(({ title }) => title === "Tokens by model · gpt-image-2.6-sunburst")!;
  const embedding = charts.find(
    ({ title }) => title === "Embedding tokens by model · text-embedding-3-small",
  )!;
  expect(renderObservationSvg(image, EDM115_THEME)).toContain(
    "Estimated token cost · 0.4236825 USD (catalog rates)",
  );
  expect(renderObservationSvg(embedding, EDM115_THEME)).toContain(
    "Estimated token cost · 0.000002 USD (catalog rates, Standard assumed for unreported tier)",
  );
  const browserSeries = new Function(
    `${platformReportRuntimeSource()}; return platformSeries;`,
  )() as typeof platformSeries;
  expect(browserSeries(rows)).toEqual(charts);
  const cards = renderObservationCards(browserSeries(rows), EDM115_THEME, "", "area", () => "");
  expect(cards).toContain("Estimated token cost · 0.42 USD (catalog rates)");
  expect(cards).toContain(
    "Estimated token cost · 0.00 USD (catalog rates, Standard assumed for unreported tier)",
  );
  expect(cards).not.toContain("0.4236825 USD");
  expect(cards).not.toContain("0.000002 USD");
});

test("point estimates use a known single-request long rate and identify multi-request estimates", () => {
  const tier = (inputPerMillion: number) => ({
    inputPerMillion,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 2,
  });
  const price = {
    model: "gpt-example",
    source: "fixture",
    effectiveFrom: MONDAY,
    ...tier(1),
    tiers: { standard: { short: tier(1), long: tier(2) } },
  };
  const catalog: ModelCatalog = {
    models: [],
    aliases: [],
    pricing: new Map([[price.model, [price]]]),
  };
  const usage = [MONDAY, TUESDAY].map((date, index) =>
    activity(
      date,
      "completions",
      {
        input_tokens: 400_000,
        input_cached_tokens: 0,
        output_tokens: 100,
        num_model_requests: index + 1,
      },
      { model: price.model, serviceTier: "default" },
    ),
  );
  const [chart] = platformSeries(
    summarizePlatformForReport(analytics(usage), catalog),
    "",
    "",
    "daily",
    "platform-model-tokens",
  );
  expect(chart.points[0].detail).toContain("0.8002 USD (catalog rates)");
  expect(chart.points[1].detail).toContain(
    "0.4002 USD (catalog rates, short context assumed where request sizes are unavailable)",
  );
});

test("billed Platform amounts have two decimals in interactive HTML and retain precise observations", () => {
  const chart = platformSeries(
    analytics([], [{ date: MONDAY, amount: -1.234567, currency: "USD" }]),
  )[0];
  expect(chart.points[0].value).toBe(-1.234567);
  expect(renderObservationCards([chart], EDM115_THEME, "", "bar", () => "")).toContain(
    "-1.23 USD in the selected dates",
  );
  expect(renderObservationSvg(chart, EDM115_THEME, "bar", true)).toContain("-1.23 USD&#10;");
  expect(renderObservationSvg(chart, EDM115_THEME, "bar")).toContain("-1.234567 USD&#10;");
});
