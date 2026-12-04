import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { collectRolloutEvents } from "../src/rollouts";
import {
  filterWhamAnalyticsRange,
  loadWhamAnalytics,
  mergeWhamAccounts,
} from "../src/analytics-api";
import {
  creditSeries,
  observationRuntimeSource,
  renderObservationSvg,
  timingSeries,
} from "../src/report-observations";
import { renderExtendedChartSvgs } from "../src/render-extended";
import { buildDemoDataset } from "../scripts/generate-demo";
import { loadUsageDatasets, mergeUsageDatasets } from "../src/usage-json";
import { parseArgs } from "../src/cli";
import { EDM115_THEME } from "../src/theme";

test("WHAM usage reconstructs balances backwards while preserving recorded readings and later evidence", async () => {
  const route = "/backend-api/wham/usage/credit-usage-events";
  const originalId = "private-usage-event";
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/backend-api/wham/usage") return Response.json({ credits: { balance: "100" } });
      if (path !== route) return Response.json({ data: [] });
      expect(request.headers.get("ChatGPT-Account-Id")).toBe("private-test-account");
      requests++;
      return Response.json({
        data: [
          {
            date: "2026-11-02",
            product_surface: "desktop_app",
            credit_amount: 18.84686,
            usage_id: originalId,
          },
          {
            date: "2026-11-02",
            product_surface: "cli",
            credit_amount: 1.15314,
            usage_id: "second",
          },
          {
            date: "2026-11-03",
            product_surface: "desktop_app",
            credit_amount: -0.5,
            usage_id: "adjustment",
          },
          { date: "2026-11-04", product_surface: "cli", credit_amount: 5, usage_id: "fourth" },
          { date: "2026-11-31", product_surface: "cli", credit_amount: 200, usage_id: "invalid" },
        ],
      });
    },
  });
  try {
    const options = {
      noApi: false,
      baseUrl: `http://127.0.0.1:${server.port}/backend-api`,
      auth: {
        accessToken: "fixture",
        accountId: "private-test-account",
        sourceHome: "fixture-home",
      },
      from: "2026-11-01",
      to: "2026-11-09",
      sections: ["credits"] as const,
    };
    const analytics = (await loadWhamAnalytics(options))!;
    expect(requests).toBe(1);
    expect(analytics.creditUsageEvents).toHaveLength(4);
    expect(analytics.creditBalances?.[0]?.balance).toBe(100);
    expect(JSON.stringify(analytics)).not.toContain(originalId);
    expect(JSON.stringify(analytics)).not.toContain("private-test-account");

    const newest = { observedAt: "2026-11-05T20:00:00Z", balance: 100 };
    analytics.creditBalances = [newest];
    const older = {
      ...analytics,
      creditBalances: [{ observedAt: "2026-11-02T20:00:00Z", balance: 120 }],
      creditUsageEvents: analytics.creditUsageEvents!.filter((row) => row.date === "2026-11-02"),
    };
    const separateAccount = {
      ...analytics,
      accountId: "different-account-scope",
      accountLabel: "Account B",
    };
    const merged = mergeWhamAccounts([analytics, older, separateAccount])!;
    expect(merged.accounts?.map((row) => row.creditUsageEvents?.length)).toEqual([4, 4]);
    const unscoped = mergeWhamAccounts([
      { ...older, accountId: undefined },
      { ...analytics, accountId: undefined },
    ])!;
    expect(unscoped.creditBalances).toEqual(older.creditBalances);
    expect(unscoped.creditUsageEvents).toEqual(older.creditUsageEvents);

    const demo = await buildDemoDataset();
    demo.analytics = filterWhamAnalyticsRange(merged, "2026-11-01", "2026-11-03");
    const [daily, otherAccount] = creditSeries(demo);
    expect(daily.points.map(({ value, inferred }) => [value, inferred])).toEqual([
      [140, true],
      [120, false],
      [105, true],
      [100, true],
      [100, false],
    ]);
    expect(otherAccount.points.slice(0, 3).map(({ value }) => value)).toEqual([124.5, 104.5, 105]);
    expect(daily.points[1].detail).toContain("desktop app · 18.84686 credits");
    expect(daily.summary).toContain("100 credits · 2026-11-05 UTC · 4.00 USD estimated");
    const [weekly] = creditSeries(demo, "2026-11-01", "2026-11-03", "weekly");
    expect(weekly.points.map(({ value }) => value)).toEqual([140, 105]);
    expect(creditSeries(demo, "2026-11-03", "2026-11-03", "cumulative")[0].points[0].value).toBe(
      105,
    );

    demo.creditUsdRate = parseArgs(["collect", "--credit-usd-rate", "0.05"]).creditUsdRate;
    const input = join(mkdtempSync(join(tmpdir(), "codex-credit-events-")), "usage-data.json");
    writeFileSync(input, JSON.stringify(demo));
    const rebuilt = mergeUsageDatasets(loadUsageDatasets([input, input]), {
      timezone: demo.timezone,
      from: null,
      to: null,
    });
    expect(rebuilt.creditUsdRate).toBe(0.05);
    const exports = renderExtendedChartSvgs(rebuilt, ["credits"]).filter(({ name }) =>
      name.startsWith("codex-credit-balance-"),
    );
    expect(exports.map(({ name }) => name)).toEqual([
      "codex-credit-balance-1",
      "codex-credit-balance-2",
    ]);
    expect(exports[0].svg).toContain("5.00 USD estimated");
    await loadWhamAnalytics({ ...options, sections: ["speed"] });
    expect(requests).toBe(1);
  } finally {
    server.stop(true);
  }
});

test("rollout timing pairs completed turns and measures timed assistant messages separately", async () => {
  const home = mkdtempSync(join(tmpdir(), "codex-timings-"));
  const sessions = join(home, "sessions");
  const cacheDir = join(home, "cache");
  mkdirSync(sessions);
  const start = Date.parse("2026-11-30T23:59:54.000Z");
  const event = (offset: number, type: string, fields: object) => ({
    timestamp: new Date(start + offset).toISOString(),
    type: "event_msg",
    payload: { type, ...fields },
  });
  const usage = { input_tokens: 90, output_tokens: 60, total_tokens: 150 };
  const records = [
    event(0, "task_started", { turn_id: "turn-a" }),
    {
      timestamp: new Date(start).toISOString(),
      type: "turn_context",
      payload: { turn_id: "turn-a", model: "gpt-test" },
    },
    event(2_000, "item_completed", {
      turn_id: "turn-a",
      item: { type: "AgentMessage", id: "message-a" },
      started_at_ms: start + 1_000,
      completed_at_ms: start + 2_000,
      content_token_count: 30,
    }),
    event(2_500, "item_completed", {
      turn_id: "turn-a",
      item: { type: "AgentMessage", id: "missing-duration" },
      content_token_count: 100,
    }),
    event(3_000, "token_count", { info: { last_token_usage: usage, total_token_usage: usage } }),
    event(3_500, "token_count", { info: { last_token_usage: usage, total_token_usage: usage } }),
    event(8_000, "task_complete", {
      turn_id: "turn-a",
      duration_ms: 8_000,
      time_to_first_token_ms: 1_000,
    }),
    event(9_000, "task_started", { turn_id: "turn-b" }),
    event(10_000, "token_count", {
      info: {
        last_token_usage: usage,
        total_token_usage: { output_tokens: 120, total_tokens: 300 },
      },
    }),
    event(11_000, "turn_aborted", { turn_id: "turn-b" }),
    event(12_000, "task_complete", { turn_id: "turn-b", duration_ms: 3_000 }),
  ];
  writeFileSync(
    join(sessions, "rollout-2026-11-30T23-59-54-00000000-0000-0000-0000-000000000001.jsonl"),
    records.map((row) => JSON.stringify(row)).join("\n"),
  );
  const options = {
    homes: [{ path: home, label: "test" }],
    timezone: "UTC",
    from: null,
    to: null,
    cacheDir,
  };
  const fresh = await collectRolloutEvents(options);
  const cached = await collectRolloutEvents(options);

  expect(fresh.timingSamples).toMatchObject([
    { kind: "assistant-message", date: "2026-11-30", outputTokens: 30, durationMs: 1_000 },
    {
      kind: "turn",
      date: "2026-12-01",
      outputTokens: 60,
      durationMs: 8_000,
      timeToFirstTokenMs: 1_000,
    },
  ]);
  expect(cached.cache.hits).toBe(1);
  expect(cached.timingSamples).toEqual(fresh.timingSamples);
  expect((await collectRolloutEvents({ ...options, from: "2026-12-01" })).timingSamples).toEqual(
    fresh.timingSamples.slice(1),
  );
  const series = timingSeries(fresh.timingSamples);
  expect(series.map((chart) => chart.points.map((point) => point.value))).toEqual([[30], [7.5]]);
  expect(series[1].summary).toContain("1 s median to first token (1 turn)");
  const turn = fresh.timingSamples[1];
  expect(
    timingSeries(
      [turn, { ...turn, id: "f".repeat(64), outputTokens: 30, durationMs: 1_000 }],
      "2026-12-01",
    )[0].points[0].value,
  ).toBe(10);

  const message = fresh.timingSamples[0];
  const samples = [
    message,
    { ...message, date: "2026-12-01", outputTokens: 90, durationMs: 3_000 },
    { ...message, date: "2026-12-08", outputTokens: 100, durationMs: 1_000 },
  ];
  const [weekly] = timingSeries(samples, "2026-12-01", "", "weekly");
  expect(weekly.points).toEqual([
    { date: "2026-11-30", value: 30, detail: "1 sample" },
    { date: "2026-12-07", value: 100, detail: "1 sample" },
  ]);
  expect(weekly.summary).toContain("47.5 tokens/s duration-weighted");
  expect(weekly.summary).toContain("65 tokens/s p50 across timed messages");
  const [cumulative] = timingSeries(samples, "2026-12-01", "", "cumulative");
  expect(cumulative.points.at(-1)).toEqual({
    date: "2026-12-08",
    value: 47.5,
    detail: "2 samples",
  });

  const [covered] = timingSeries(fresh.timingSamples, "", "", "daily", fresh.auditFacts);
  expect(covered.summary).toContain("1/2 recorded messages timed");
  expect(covered.points[0]?.detail).toContain("1/2 recorded messages timed");
  expect(covered.points[0]?.detail).toContain("gpt-test · 1/2 timed");
  const [partiallyCovered] = timingSeries(
    samples,
    "",
    "2026-12-07",
    "cumulative",
    fresh.auditFacts,
  );
  expect(partiallyCovered.summary).toContain(
    "1/2 recorded messages timed in covered records · 2 chart samples",
  );
  expect(partiallyCovered.points.at(-1)?.detail).toContain(
    "2 samples · 1/2 recorded messages timed in covered records",
  );
});

test("speed charts leave unmeasured daily, weekly, and running-rate periods empty", () => {
  const cases = [
    {
      mode: "daily",
      from: "2026-12-01",
      to: "2026-12-12",
      measured: ["2026-12-03", "2026-12-04", "2026-12-08", "2026-12-09"],
      firstTick: "2026-12-01",
      lastTick: "2026-12-12",
    },
    {
      mode: "cumulative",
      from: "2026-12-01",
      to: "2026-12-12",
      measured: ["2026-12-03", "2026-12-04", "2026-12-08", "2026-12-09"],
      firstTick: "2026-12-01",
      lastTick: "2026-12-12",
    },
    {
      mode: "weekly",
      from: "2026-11-25",
      to: "2027-01-03",
      measured: ["2026-12-01", "2026-12-08", "2026-12-22", "2026-12-29"],
      firstTick: "2026-11-23",
      lastTick: "2026-12-28",
    },
  ] as const;
  const renderInReport = new Function(
    `${observationRuntimeSource()}\nreturn renderObservationSvg;`,
  )() as typeof renderObservationSvg;
  for (const { mode, from, to, measured, firstTick, lastTick } of cases) {
    const samples = measured.map((date, index) => ({
      kind: "assistant-message" as const,
      id: date,
      date,
      observedAt: `${date}T00:00:00Z`,
      outputTokens: 10 + index * 5,
      durationMs: 1_000,
    }));
    const [chart] = timingSeries(samples, from, to, mode);
    const svg = renderInReport(chart, EDM115_THEME, "area", true);
    const standalone = renderObservationSvg(chart, EDM115_THEME);
    const lineRuns = (value: string) =>
      [...value.matchAll(/<polyline points="([^"]+)"/g)].map(
        ([, points]) => points.split(" ").length,
      );
    expect(lineRuns(svg)).toEqual([2, 2]);
    expect(lineRuns(standalone)).toEqual([2, 2]);
    expect(svg).toContain(`>${firstTick}</text>`);
    expect(svg).toContain(`>${lastTick}</text>`);
    const centers = [...svg.matchAll(/<circle cx="([\d.]+)"/g)].map(([, x]) => Number(x));
    const gapCenter = (centers[1] + centers[2]) / 2;
    const bars = renderInReport(chart, EDM115_THEME, "bar", true);
    for (const markup of [svg, bars]) {
      const hits = [
        ...markup.matchAll(/<rect class="hit" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g),
      ].map(([, x, width]) => [Number(x), Number(x) + Number(width)]);
      expect(hits).toHaveLength(4);
      expect(centers.every((x, index) => x > hits[index][0] && x < hits[index][1])).toBe(true);
      expect(hits[1][1]).toBeLessThan(gapCenter);
      expect(hits[2][0]).toBeGreaterThan(gapCenter);
    }
  }
});

test("a single speed measurement keeps one small keyboard and hover target", () => {
  const [chart] = timingSeries(
    [
      {
        kind: "turn",
        id: "turn",
        date: "2026-12-03",
        observedAt: "2026-12-03T00:00:00Z",
        outputTokens: 60,
        durationMs: 1_000,
      },
    ],
    "2026-12-01",
    "2026-12-12",
  );
  const svg = renderObservationSvg(chart, EDM115_THEME, "area", true);
  const hit = [...svg.matchAll(/<rect class="hit" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)];
  expect(hit).toHaveLength(1);
  expect(Number(hit[0][1])).toBeGreaterThan(68);
  expect(Number(hit[0][1]) + Number(hit[0][2])).toBeLessThan(463);
  expect(svg).toContain('tabindex="0"');
  expect(svg).toContain('data-tip="2026-12-03&#10;60 tokens/s&#10;1 sample"');
  expect(svg).not.toContain("<polyline");
});

test("portable credit readings keep same-label API and Daybreak wallets separate in batch images", async () => {
  const demo = await buildDemoDataset();
  demo.analytics = undefined;
  demo.local.timingSamples = undefined;
  demo.local.auditFacts = undefined;
  const root = mkdtempSync(join(tmpdir(), "credit-wallets-"));
  const input = join(root, "usage.json");
  const api = {
    wallet: "api-platform",
    label: "Ledger",
    observedAt: "2026-09-10",
    balance: -0.5,
  } as const;
  const daybreak = { ...api, wallet: "daybreak", balance: 500 } as const;
  demo.externalCreditBalances = [
    api,
    daybreak,
    { ...api, observedAt: "2026-09-11T12:00:00Z", balance: 4 },
    { ...api, observedAt: "2026-09-11T20:00:00Z", balance: 3 },
    { ...api, observedAt: "2026-09-16", balance: 0 },
  ];
  writeFileSync(input, JSON.stringify(demo));
  const [loaded] = loadUsageDatasets([input]);
  const merged = mergeUsageDatasets([loaded, loaded], {
    timezone: loaded.timezone,
    from: null,
    to: null,
  });
  expect(merged.externalCreditBalances).toHaveLength(5);
  const exports = renderExtendedChartSvgs(merged, ["credits"]);
  expect(exports.map((chart) => chart.name)).toEqual([
    "api-platform-credit-balance-1",
    "daybreak-credit-balance-2",
  ]);
  expect(exports[0].svg).toContain("-0.5 USD");
  expect(exports[1].svg).toContain("500 USD");
  const [daily, otherWallet] = creditSeries(merged, "2026-09-11", "2026-09-16").filter(
    ({ unit }) => unit === "USD",
  );
  expect(daily.points.map(({ date, value }) => [date, value])).toEqual([
    ["2026-09-11", 3],
    ["2026-09-16", 0],
  ]);
  expect(daily.summary).toContain("0 USD · 2026-09-16 UTC");
  expect(otherWallet.points).toEqual([]);
  expect(otherWallet.summary).toBe("");
  const weekly = creditSeries(merged, "2026-09-10", "2026-09-12", "weekly").find(
    ({ name }) => name === daily.name,
  )!;
  expect(weekly.points).toEqual([
    { date: "2026-09-07", value: 3, detail: "Imported", observedAt: "2026-09-11T20:00:00.000Z" },
  ]);
  expect(
    creditSeries(merged, "2026-09-11", "2026-09-16", "cumulative").find(
      ({ name }) => name === daily.name,
    )?.points,
  ).toEqual(daily.points);
  expect(renderExtendedChartSvgs(merged, ["speed"])).toEqual([]);
  expect(
    parseArgs(["generate", "--credit-balances-json", "balances.json"]).creditBalancesJson,
  ).toBe("balances.json");
});
