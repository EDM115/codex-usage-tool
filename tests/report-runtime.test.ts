import { expect, test } from "bun:test";

import {
  buildRoiMetrics,
  buildUsageTrend,
  mergeSurfaceRows,
  rangeForPreset,
  reportRuntimeSource,
  renderUsageTrend,
  roiCurveSegments,
  summarizeTokenComposition,
  type SurfaceUsageRow,
} from "../src/report-runtime";
import { EDM115_THEME } from "../src/theme";
import type { DailyUsage } from "../src/types";

test("rangeForPreset keeps rolling presets Codex-anchored and expands only All time to payment months", () => {
  const codexDates = ["2026-01-20", "2026-08-09"];
  const paymentMonths = ["2025-02", "2026-10"];

  expect(rangeForPreset(codexDates, "7d", paymentMonths)).toEqual({
    from: "2026-08-03",
    to: "2026-08-09",
  });
  expect(rangeForPreset(codexDates, "30d", paymentMonths)).toEqual({
    from: "2026-07-11",
    to: "2026-08-09",
  });
  expect(rangeForPreset(codexDates, "90d", paymentMonths)).toEqual({
    from: "2026-05-12",
    to: "2026-08-09",
  });
  expect(rangeForPreset(codexDates, "all", paymentMonths)).toEqual({
    from: "2025-02-01",
    to: "2026-10-31",
  });
});

test("rangeForPreset does not clamp rolling ranges and supports payment-only fallback", () => {
  expect(rangeForPreset(["2026-07-29", "2026-07-31"], "30d", ["2025-02"])).toEqual({
    from: "2026-07-02",
    to: "2026-07-31",
  });
  expect(rangeForPreset([], "30d", ["2026-06"])).toEqual({ from: "2026-06-01", to: "2026-06-30" });
  expect(rangeForPreset([], "all", ["2026-02", "2026-06"])).toEqual({
    from: "2026-02-01",
    to: "2026-06-30",
  });
  expect(rangeForPreset([], "30d")).toEqual({ from: "", to: "" });
});

test("summarizeTokenComposition preserves unknown backend and local residual tokens", () => {
  const summary = summarizeTokenComposition([
    reportDay("2026-07-01", {
      total: 130,
      input: 80,
      cached: 50,
      output: 30,
      reasoning: 10,
      backendOnly: 20,
    }),
  ]);

  expect(summary).toEqual({
    input: 80,
    output: 30,
    backendOnly: 20,
    localResidual: 20,
    unknown: 40,
    cachedInput: 50,
    uncachedInput: 30,
    cacheCounterExcess: 0,
    reasoningOutput: 10,
    visibleOutput: 20,
    reasoningCounterExcess: 0,
  });
});

test("summarizeTokenComposition clamps malformed subset counters and reports their excess", () => {
  const summary = summarizeTokenComposition([
    reportDay("2026-07-01", {
      total: 30,
      input: 20,
      cached: 25,
      output: 10,
      reasoning: 15,
      backendOnly: 0,
    }),
  ]);

  expect(summary.cachedInput).toBe(20);
  expect(summary.uncachedInput).toBe(0);
  expect(summary.cacheCounterExcess).toBe(5);
  expect(summary.reasoningOutput).toBe(10);
  expect(summary.visibleOutput).toBe(0);
  expect(summary.reasoningCounterExcess).toBe(5);
});

test("buildRoiMetrics counts full payments on inclusive dates and exposes both percentages", () => {
  const daily = [reportDayWithCost("2026-06-30", 2), reportDayWithCost("2026-07-01", 6)];
  const metrics = buildRoiMetrics(
    daily,
    { "2026-06-29": 49, "2026-06-30": 1, "2026-07-01": 1, "2026-07-02": 75 },
    "2026-06-30",
    "2026-07-01",
  );

  expect(metrics.amountPaid).toBe(2);
  expect(metrics.estimatedApiValue).toBe(8);
  expect(metrics.valueCoveragePercent).toBe(400);
  expect(metrics.conventionalRoiPercent).toBe(300);
  expect(metrics.status).toBe("positive");
  expect(metrics.color).toBe("#50fa7b");
  expect(metrics.monthly).toEqual([
    {
      month: "2026-06",
      amountPaid: 1,
      estimatedApiValue: 2,
      valueCoveragePercent: 200,
      conventionalRoiPercent: 100,
      status: "positive",
      color: "#50fa7b",
    },
    {
      month: "2026-07",
      amountPaid: 1,
      estimatedApiValue: 6,
      valueCoveragePercent: 600,
      conventionalRoiPercent: 500,
      status: "positive",
      color: "#50fa7b",
    },
  ]);
});

test("a single subscription is counted in full by the 20th only if the 4th is in range", () => {
  const payments = { "2026-11-04": 240 };
  expect(buildRoiMetrics([], payments, "2026-11-01", "2026-11-20").amountPaid).toBe(240);
  expect(buildRoiMetrics([], payments, "2026-11-01", "2026-11-03").amountPaid).toBe(0);
  expect(buildRoiMetrics([], payments, "2026-11-05", "2026-11-20").amountPaid).toBe(0);
});

test("buildRoiMetrics handles zero spend, negative value and cent equality", () => {
  const zero = buildRoiMetrics(
    [reportDayWithCost("2026-07-01", 3)],
    { "2026-07-01": 0 },
    "2026-07-01",
    "2026-07-01",
  );
  expect(zero.valueCoveragePercent).toBeNull();
  expect(zero.conventionalRoiPercent).toBeNull();
  expect(zero.status).toBe("positive");

  const negative = buildRoiMetrics(
    [reportDayWithCost("2026-07-01", 0.1)],
    { "2026-07-01": 1 },
    "2026-07-01",
    "2026-07-01",
  );
  expect(negative.amountPaid).toBe(1);
  expect(negative.status).toBe("negative");
  expect(negative.color).toBe("#ff5555");

  const equal = buildRoiMetrics(
    [reportDayWithCost("2026-07-01", 1.003)],
    { "2026-07-01": 1.004 },
    "2026-07-01",
    "2026-07-01",
  );
  expect(equal.status).toBe("break-even");
  expect(equal.color).toBe("#f1fa8c");
});

test("buildRoiMetrics includes payment-only months before the first Codex entry", () => {
  const metrics = buildRoiMetrics(
    [reportDayWithCost("2026-07-01", 20)],
    { "2026-05-15": 31, "2026-07-05": 31 },
    "2026-05-01",
    "2026-07-31",
  );

  expect(metrics.amountPaid).toBe(62);
  expect(metrics.estimatedApiValue).toBe(20);
  expect(metrics.monthly[0]).toEqual({
    month: "2026-05",
    amountPaid: 31,
    estimatedApiValue: 0,
    valueCoveragePercent: 0,
    conventionalRoiPercent: -100,
    status: "negative",
    color: "#ff5555",
  });
});

test("roiCurveSegments keeps payment-only ROI points and leaves gaps where spend is zero", () => {
  const metrics = buildRoiMetrics(
    [
      reportDayWithCost("2026-05-01", 0),
      reportDayWithCost("2026-06-01", 4),
      reportDayWithCost("2026-07-01", 8),
    ],
    { "2026-05-15": 31, "2026-07-05": 31 },
    "2026-05-01",
    "2026-07-31",
  );

  expect(metrics.monthly.slice(0, 2).map((month) => month.conventionalRoiPercent)).toEqual([
    -100,
    null,
  ]);
  expect(metrics.monthly[2].conventionalRoiPercent).toBeCloseTo(-74.19354838709677);
  expect(
    roiCurveSegments(metrics.monthly).map((segment) => segment.map((month) => month.month)),
  ).toEqual([["2026-05"], ["2026-07"]]);
});

test("chart label sampling anchors both edges without crowding the final tick", () => {
  const sampleLabelIndexes = new Function(
    `${reportRuntimeSource()}\nreturn typeof __codexReportRuntime.sampleLabelIndexes === "function" ? __codexReportRuntime.sampleLabelIndexes : null;`,
  )() as ((itemCount: number, maxLabels: number) => number[]) | null;

  expect(sampleLabelIndexes).not.toBeNull();
  expect(sampleLabelIndexes?.(30, 8)).toEqual([0, 4, 8, 12, 16, 20, 24, 29]);
  expect(sampleLabelIndexes?.(7, 8)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(sampleLabelIndexes?.(0, 8)).toEqual([]);
});

test("mergeSurfaceRows combines known aliases and preserves per-source tooltip details", () => {
  const rows = mergeSurfaceRows([
    surfaceRow("Sdk Ts", { textTotalTokens: 400, turns: 12, users: 3 }),
    surfaceRow("Sdk", { percent: 9.4, turns: 2, users: 5 }),
    surfaceRow("Github", { textTotalTokens: 100, turns: 4 }),
    surfaceRow("GitHub code review", { percent: 0.1, turns: 1 }),
    surfaceRow("Unknown Default", { turns: 18 }),
    surfaceRow("Unknown", { percent: 0.3 }),
  ]);

  expect(rows.map((row) => row.surface)).toEqual(["Sdk", "GitHub", "Unknown"]);
  expect(rows[0]).toMatchObject({
    textTotalTokens: 400,
    percent: 9.4,
    turns: 14,
    users: 5,
  });
  expect(rows[0]?.details.map((detail) => detail.surface)).toEqual(["Sdk Ts", "Sdk"]);
  expect(rows[1]?.details.map((detail) => detail.surface)).toEqual([
    "Github",
    "GitHub code review",
  ]);
  expect(rows[2]).toMatchObject({ percent: 0.3, turns: 18 });
  expect(rows[2]?.details.map((detail) => detail.surface)).toEqual(["Unknown Default", "Unknown"]);
});

test("reportRuntimeSource evaluates the exact exported helpers", () => {
  const runtime = new Function(
    `${reportRuntimeSource()}\nreturn { rangeForPreset, summarizeTokenComposition, buildRoiMetrics, roiCurveSegments, mergeSurfaceRows };`,
  )() as {
    rangeForPreset: typeof rangeForPreset;
    summarizeTokenComposition: typeof summarizeTokenComposition;
    buildRoiMetrics: typeof buildRoiMetrics;
    roiCurveSegments: typeof roiCurveSegments;
    mergeSurfaceRows: typeof mergeSurfaceRows;
  };
  const dates = ["2026-07-01", "2026-07-31"];
  const days = [
    reportDay("2026-07-31", {
      total: 100,
      input: 60,
      cached: 40,
      output: 30,
      reasoning: 12,
      backendOnly: 15,
    }),
  ];
  const costDays = [reportDayWithCost("2026-07-31", 2)];

  expect(runtime.rangeForPreset(dates, "30d", ["2026-01"])).toEqual(
    rangeForPreset(dates, "30d", ["2026-01"]),
  );
  expect(runtime.summarizeTokenComposition(days)).toEqual(summarizeTokenComposition(days));
  expect(
    runtime.buildRoiMetrics(costDays, { "2026-07-31": 31 }, "2026-07-31", "2026-07-31"),
  ).toEqual(buildRoiMetrics(costDays, { "2026-07-31": 31 }, "2026-07-31", "2026-07-31"));
  expect(
    runtime.roiCurveSegments(
      buildRoiMetrics(costDays, { "2026-07-31": 31 }, "2026-07-31", "2026-07-31").monthly,
    ),
  ).toEqual(
    roiCurveSegments(
      buildRoiMetrics(costDays, { "2026-07-31": 31 }, "2026-07-31", "2026-07-31").monthly,
    ),
  );
  const surfaceRows = [surfaceRow("Unknown Default", { turns: 2 }), surfaceRow("Unknown")];
  expect(runtime.mergeSurfaceRows(surfaceRows)).toEqual(mergeSurfaceRows(surfaceRows));
});

test("the report trend totals tokens and estimated cost over the same periods", () => {
  const buildUsageTrend = new Function(`${reportRuntimeSource()}\nreturn buildUsageTrend;`)();
  const days = [
    { ...reportDayWithCost("2026-06-26", 2), totalTokens: 1_000_000 },
    { ...reportDayWithCost("2026-06-28", 2), totalTokens: 1_000_000 },
    { ...reportDayWithCost("2026-06-29", 16), totalTokens: 2_000_000 },
  ];

  expect(buildUsageTrend(days, "weekly")).toMatchObject([
    { label: "2026-06-22", tokens: 2_000_000, cost: 4 },
    { label: "2026-06-29", tokens: 2_000_000, cost: 16 },
  ]);
  expect(buildUsageTrend(days.slice(1), "cumulative")).toMatchObject([
    { label: "2026-06-28", tokens: 1_000_000, cost: 2 },
    { label: "2026-06-29", tokens: 3_000_000, cost: 18 },
  ]);
});

test("the combined trend separates billed USD and uses measured input for cache rate", () => {
  const codex = {
    ...reportDay("2026-06-26", {
      total: 130,
      input: 100,
      cached: 30,
      output: 30,
      reasoning: 5,
      backendOnly: 0,
    }),
    estimatedCostUsd: 2,
  };
  const combined = {
    ...codex,
    totalTokens: 480,
    estimatedCostUsd: -2,
    platform: {
      breakdown: {
        totalTokens: 350,
        inputTokens: 300,
        cachedInputTokens: 70,
        outputTokens: 50,
        reasoningOutputTokens: 10,
      },
      models: {},
      billedCostUsd: -4,
      cacheRateInputTokens: 200,
      cachedInputTokensForRate: 60,
      reasoningMetricOutputTokens: 30,
      reasoningOutputTokensForRate: 8,
    },
  };
  expect(summarizeTokenComposition([combined])).toMatchObject({
    input: 400,
    output: 80,
    cachedInput: 90,
    uncachedInput: 210,
    cacheRate: 30,
    unclassifiedInput: 100,
    reasoningOutput: 13,
    visibleOutput: 47,
    unclassifiedOutput: 20,
  });
  const trend = buildUsageTrend([combined], "daily");
  expect(trend[0]).toMatchObject({
    tokens: 480,
    cost: -2,
    platformTokens: 350,
    platformBilledUsd: -4,
  });
  const svg = renderUsageTrend(trend, "daily", "bar", EDM115_THEME, {
    tokens: String,
    money: (value) => value.toFixed(2),
    escape: String,
  });
  expect(svg).toContain("Platform billed : -4.00");
  expect(svg).toContain("Codex estimated cost : 2.00");
  expect(svg).not.toContain('height="-');
  expect(
    buildRoiMetrics([codex], { "2026-06-26": 1 }, "2026-06-26", "2026-06-26").estimatedApiValue,
  ).toBe(2);
});

test("the interactive trend omits the mode label and uses its billed cost formatter", () => {
  const series = [
    {
      label: "2026-06-22",
      tokens: 100,
      localTokens: 100,
      unattributedTokens: 0,
      cost: 1.0000123,
      costPerMillion: 10000.123,
      platformBilledUsd: 0.0000123,
    },
  ];
  const format = {
    tokens: String,
    money: String,
    billedMoney: (value: number) => value.toFixed(2),
    escape: String,
  };
  const html = renderUsageTrend(series, "weekly", "bar", EDM115_THEME, format, true);
  const svg = renderUsageTrend(series, "weekly", "bar", EDM115_THEME, format);

  expect(html).toContain("<title>Weekly token usage and combined cost</title>");
  expect(html).not.toContain(">Weekly</text>");
  expect(html).toContain("Platform billed : 0.00&#10;");
  expect(svg).toContain(">Weekly</text>");
  expect(svg).toContain("Platform billed : $0.000012&#10;");
});

function surfaceRow(
  surface: string,
  values: Partial<Omit<SurfaceUsageRow, "surface" | "details">> = {},
): SurfaceUsageRow {
  return {
    surface,
    credits: 0,
    percent: 0,
    turns: 0,
    threads: 0,
    users: 0,
    textTotalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    ...values,
  };
}

function reportDay(
  date: string,
  values: {
    total: number;
    input: number;
    cached: number;
    output: number;
    reasoning: number;
    backendOnly: number;
  },
): DailyUsage {
  return {
    date,
    totalTokens: values.total + values.backendOnly,
    backendTokens: values.total + values.backendOnly,
    localTokens: {
      totalTokens: values.total,
      inputTokens: values.input,
      cachedInputTokens: values.cached,
      outputTokens: values.output,
      reasoningOutputTokens: values.reasoning,
    },
    unattributedTokens: values.backendOnly,
    sourceTotal: "backend",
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

function reportDayWithCost(date: string, estimatedCostUsd: number): DailyUsage {
  const day = reportDay(date, {
    total: 0,
    input: 0,
    cached: 0,
    output: 0,
    reasoning: 0,
    backendOnly: 0,
  });
  day.estimatedCostUsd = estimatedCostUsd;
  return day;
}
