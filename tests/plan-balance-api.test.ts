import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildDemoDataset } from "../scripts/generate-demo";
import { filterWhamAnalyticsRange, loadWhamAnalytics, mergeWhamAccounts } from "../src/analytics-api";
import { currentRemainingBasisPoints } from "../src/analytics-extended";
import type { WhamAnalytics, WhamPlanLimitBalanceHistory } from "../src/types";
import { loadUsageDatasets, mergeUsageDatasets } from "../src/usage-json";

const route = "/backend-api/wham/usage/plan_limit_balance_history";
const options = {
  noApi: false,
  from: "2026-11-01",
  to: "2026-11-30",
  auth: { accessToken: "fixture-token", accountId: "fixture-account", sourceHome: "fixture" },
  sections: ["plan-balance"] as const,
};
const earlier = "2026-11-10T12:00:00Z";
const later = "2026-11-11T13:00:00Z";
const reset = "2026-11-11T16:00:00Z";
const rawPoint = (observed_at: string, remaining_basis_points: number) => ({
  observed_at, remaining_basis_points, estimated_reset_at: reset, plan_type: "plus",
});
const point = (observedAt: string, remainingBasisPoints: number) => ({
  observedAt, remainingBasisPoints, estimatedResetAt: reset, planType: "plus",
});

function whamFixture(balance: (params: URLSearchParams) => Response, shortUsed = () => 100) {
  const requests: Array<{ url: string; method: string; headers: Headers }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push({ url: request.url, method: request.method, headers: new Headers(request.headers) });
      const url = new URL(request.url);
      if (url.pathname === route) return balance(url.searchParams);
      if (url.pathname === "/backend-api/wham/usage")
        return Response.json({
          rate_limit: {
            primary_window: { limit_window_seconds: 604800, used_percent: 67.15 },
            secondary_window: { limit_window_seconds: 18060, used_percent: shortUsed() },
          },
        });
      return Response.json({ data: [] });
    },
  });
  return { requests, baseUrl: `http://127.0.0.1:${server.port}/backend-api`, stop: () => server.stop(true) };
}

test("plan balance fetches both windows, paginates opaque cursors and counts every WHAM request", async () => {
  const cursor = "not-a-public+cursor/== #&?";
  const fixture = whamFixture((params) => {
    if (params.get("window_minutes") === "10080")
      return Response.json({ window_minutes: 10080, data_as_of: later, points: [rawPoint(earlier, 9854.220795)], next_cursor: null });
    if (params.has("cursor"))
      return Response.json({ points: [rawPoint(later, 3333), rawPoint(earlier, 7777)], next_cursor: null });
    return Response.json({ data_as_of: later, points: [rawPoint(later, 1234)], next_cursor: cursor });
  });
  try {
    let count = 0;
    const progress: Array<[number, number, string[]]> = [];
    const analytics = (await loadWhamAnalytics({
      ...options,
      baseUrl: fixture.baseUrl,
      onRequestProgress: (completed, total, active) => progress.push([completed, total, active]),
      onRequestsComplete: (requests) => { count = requests; },
    }))!;
    expect(analytics.error).toBeUndefined();
    const requests = fixture.requests.filter((request) => new URL(request.url).pathname === route);
    expect(requests).toHaveLength(3);
    for (const { headers } of requests) {
      expect(headers.get("x-openai-web-frontend")).toBe("codex_webview");
      expect(headers.get("x-openai-codex-window-type")).toBe("electron");
      expect(headers.get("x-openai-codex-desktop-build-flavor")).toBe("prod");
      expect(headers.get("x-openai-codex-desktop-version")).toMatch(/^\d+\.\d+\.\d+$/);
      expect(headers.get("User-Agent")).toStartWith("codex-usage-tool/");
    }
    for (const { url, headers } of fixture.requests)
      if (new URL(url).pathname !== route) expect(headers.has("x-openai-web-frontend")).toBe(false);
    expect(requests.every((request) => request.method === "GET" && request.headers.get("Authorization") === "Bearer fixture-token" && request.headers.get("ChatGPT-Account-Id") === "fixture-account")).toBe(true);
    expect(requests.map((request) => new URL(request.url).search).sort()).toEqual([
      "?window_minutes=10080", "?window_minutes=300", `?window_minutes=300&cursor=${encodeURIComponent(cursor)}`,
    ]);
    expect(count).toBe(8);
    expect(count).toBe(fixture.requests.length);
    expect(progress[0]).toEqual([0, 7, []]);
    expect(progress.at(-1)).toEqual([8, 8, []]);
    expect(progress.every(([completed, total, active]) => completed <= total && active.length <= 4)).toBe(true);
    const [short, weekly] = analytics.planLimitBalanceHistory!;
    expect(short).toMatchObject({
      windowMinutes: 300, dataAsOf: later, currentRemainingBasisPoints: 0, points: [point(earlier, 7777), point(later, 1234)],
    });
    expect(weekly).toMatchObject({
      windowMinutes: 10080, dataAsOf: later, currentRemainingBasisPoints: 3285, points: [point(earlier, 9854.220795)],
    });
    expect(Number.isFinite(Date.parse(short.capturedAt!))).toBe(true);
    expect(weekly.capturedAt).toBe(short.capturedAt);
    expect(JSON.stringify(analytics)).not.toContain("fixture-account");
    expect(JSON.stringify(analytics)).not.toContain("not-a-public");
    await loadWhamAnalytics({ ...options, baseUrl: fixture.baseUrl, noApi: true });
    expect(fixture.requests).toHaveLength(count);
    await loadWhamAnalytics({ ...options, baseUrl: fixture.baseUrl, sections: ["limits-model"] });
    expect(fixture.requests.filter((request) => new URL(request.url).pathname === route)).toHaveLength(3);
    await loadWhamAnalytics({ ...options, baseUrl: fixture.baseUrl, sections: undefined });
    expect(fixture.requests.filter((request) => new URL(request.url).pathname === route)).toHaveLength(6);
  } finally {
    fixture.stop();
  }
});

test("current plan balances require the matching window duration and an explicit numeric percentage", () => {
  const remaining = (seconds: unknown, used: unknown) =>
    currentRemainingBasisPoints({ rate_limit: { primary_window: { limit_window_seconds: seconds, used_percent: used } } }, 300);
  expect(remaining(17940, 0)).toBe(10000);
  expect(remaining(17939, 50)).toBeUndefined();
  expect(remaining(undefined, 20)).toBeUndefined();
  expect(remaining(604800, 50)).toBeUndefined();
  for (const invalid of [-1, 101, "47", null, undefined, NaN]) expect(remaining(18000, invalid)).toBeUndefined();
});

test("a 409 restarts that window once without mixing snapshots, optional 404s do not warn", async () => {
  let shortCalls = 0;
  let weeklyCalls = 0;
  const fixture = whamFixture((params) => {
    if (params.get("window_minutes") === "10080") {
      weeklyCalls++;
      return new Response(null, { status: 404 });
    }
    shortCalls++;
    if (params.has("cursor")) return new Response(null, { status: 409 });
    if (shortCalls === 1) return Response.json({ points: [rawPoint(earlier, 3210)], next_cursor: "stale" });
    return Response.json({ points: [rawPoint(later, 0)], next_cursor: null });
  });
  try {
    let count = 0;
    const analytics = await loadWhamAnalytics({ ...options, baseUrl: fixture.baseUrl, onRequestsComplete: (n) => { count = n; } });
    expect([shortCalls, weeklyCalls, count]).toEqual([3, 1, 9]);
    expect(analytics?.error).toBeUndefined();
    expect(analytics?.planLimitBalanceHistory).toHaveLength(1);
    expect(analytics?.planLimitBalanceHistory?.[0].points).toEqual([point(later, 0)]);
  } finally {
    fixture.stop();
  }
});

test("bad pages, repeated cursors and persistent conflicts discard the affected window without dropping valid results", async () => {
  for (const [failure, warning] of [
    [new Response(null, { status: 409 }), "409"],
    [Response.json({ points: [rawPoint(later, 1234)] }, { status: 500 }), "500"],
    [Response.json({ points: [], next_cursor: "loop" }), "repeated cursor"],
    [Response.json({ points: [], next_cursor: 42 }), "invalid"],
    [Response.json({ points: [rawPoint(later, -1)] }), "invalid"],
    [Response.json({ window_minutes: 10080, points: [] }), "invalid"],
    [new Response("invalid JSON"), "invalid"],
  ] as const) {
    let calls = 0;
    const fixture = whamFixture((params) => {
      if (params.get("window_minutes") === "10080") return Response.json({ points: [rawPoint(later, 6000)] });
      calls++;
      if (calls > 4) return new Response(null, { status: 500 });
      if (params.has("cursor")) return failure.clone();
      return Response.json({ points: [rawPoint(earlier, 9999)], next_cursor: "loop" });
    });
    try {
      const analytics = await loadWhamAnalytics({ ...options, baseUrl: fixture.baseUrl });
      expect(analytics?.error).toContain(warning);
      expect(calls).toBe(warning === "409" ? 4 : 2);
      expect(analytics?.planLimitBalanceHistory?.map((row) => row.windowMinutes)).toEqual([10080]);
    } finally {
      fixture.stop();
    }
  }
});

test("offline WHAM JSON accepts normalized and snake_case balances while preserving capture metadata", async () => {
  const analyticsJson = join(mkdtempSync(join(tmpdir(), "usage-plan-balance-")), "analytics.json");
  const history: WhamPlanLimitBalanceHistory = {
    windowMinutes: 10080, dataAsOf: later, capturedAt: reset, currentRemainingBasisPoints: 8765, points: [point(later, 6789)],
  };
  writeFileSync(analyticsJson, JSON.stringify({
    accounts: [
      {
        accountId: "a",
        usage: { rate_limit: { secondary_window: { limit_window_seconds: 18000, used_percent: 33.25 } } },
        plan_limit_balance_history: {
          window_minutes: 300, data_as_of: later,
          points: [rawPoint(later, 1234), { ...rawPoint(earlier, 8765), estimated_reset_at: null }],
        },
      },
      { accountId: "b", planLimitBalanceHistory: [history] },
    ],
  }));
  const analytics = await loadWhamAnalytics({ ...options, analyticsJson, noApi: true, baseUrl: "https://example.invalid", auth: null });
  expect(analytics?.planLimitBalanceHistory).toBeUndefined();
  const [a, b] = analytics!.accounts!;
  expect(a.planLimitBalanceHistory?.[0]).toMatchObject({
    windowMinutes: 300, dataAsOf: later, currentRemainingBasisPoints: 6675,
    points: [{ ...point(earlier, 8765), estimatedResetAt: null }, point(later, 1234)],
  });
  expect(a.planLimitBalanceHistory?.[0].capturedAt).toBeUndefined();
  expect(b.planLimitBalanceHistory).toEqual([history]);
});

test("saved balances merge by account and window with the latest snapshot winning, preserving observations around a selected range", async () => {
  const demo = await buildDemoDataset();
  const old: WhamPlanLimitBalanceHistory = {
    windowMinutes: 300, dataAsOf: earlier, capturedAt: earlier, currentRemainingBasisPoints: 5678, points: [point(new Date(earlier).toISOString(), 1234)],
  };
  const latest: WhamPlanLimitBalanceHistory = {
    windowMinutes: 300, dataAsOf: later, capturedAt: reset, points: [point(later, 6000), point(earlier, 2000)],
  };
  const weekly: WhamPlanLimitBalanceHistory = { ...old, windowMinutes: 10080 };
  const snapshot = (accountId: string | undefined, ...histories: WhamPlanLimitBalanceHistory[]): WhamAnalytics => ({
    ...demo.analytics!, accounts: undefined, accountId, planLimitBalanceHistory: histories,
  });
  const a = snapshot("a", weekly, old);
  const b = snapshot("b", old);
  const merged = mergeWhamAccounts([a, b, snapshot("a", latest)])!;
  expect(merged.planLimitBalanceHistory).toBeUndefined();
  const filtered = filterWhamAnalyticsRange(merged, "2026-11-11", "2026-11-11")!;
  const [first, second] = filtered.accounts!;
  const [short, long] = first.planLimitBalanceHistory!;
  expect(short).toEqual({ ...latest, points: [point(earlier, 2000), point(later, 6000)] });
  expect(short.currentRemainingBasisPoints).toBeUndefined();
  expect(long).toEqual(weekly);
  expect(second.planLimitBalanceHistory).toEqual([old]);
  expect(mergeWhamAccounts([a, snapshot(undefined, old)])?.accounts).toBeUndefined();
  const fallback = mergeWhamAccounts([a, snapshot(undefined, latest)])!;
  expect(fallback.accounts?.[1].planLimitBalanceHistory?.[0].points).toEqual([point(later, 6000)]);

  const file = join(mkdtempSync(join(tmpdir(), "usage-plan-balance-")), "usage-data.json");
  writeFileSync(file, JSON.stringify({ ...demo, analytics: merged }));
  const rebuilt = mergeUsageDatasets(loadUsageDatasets([file, file]), { from: null, to: null, timezone: demo.timezone });
  expect(rebuilt.analytics?.accounts?.map((row) => row.planLimitBalanceHistory)).toEqual([first.planLimitBalanceHistory, second.planLimitBalanceHistory]);
});

test("portable JSON rejects malformed balance histories, including nested account readings, and accepts older reports", async () => {
  const demo = await buildDemoDataset();
  const file = join(mkdtempSync(join(tmpdir(), "usage-plan-balance-")), "usage-data.json");
  const valid: WhamPlanLimitBalanceHistory = { windowMinutes: 300, dataAsOf: null, points: [point(earlier, 9876.54321)] };
  const save = (planLimitBalanceHistory: unknown) => writeFileSync(file, JSON.stringify({
    ...demo, analytics: { ...demo.analytics, accounts: [{ ...demo.analytics, accounts: undefined, planLimitBalanceHistory }] },
  }));
  save(undefined);
  expect(loadUsageDatasets([file])[0].analytics?.accounts?.[0].planLimitBalanceHistory).toBeUndefined();
  save([valid]);
  expect(loadUsageDatasets([file])[0].analytics?.accounts?.[0].planLimitBalanceHistory).toEqual([valid]);
  for (const invalid of [
    { windowMinutes: 60 }, { dataAsOf: "unknown" }, { capturedAt: 123 }, { currentRemainingBasisPoints: -1 }, { points: null },
    { points: [point("invalid timestamp", 1)] }, { points: [point("2026-02-31T12:00:00Z", 1)] }, { points: [point(earlier, 10001)] }, { points: [point(earlier, NaN)] },
    { points: [{ ...point(earlier, 2000), planType: null }] }, { points: [{ ...point(earlier, 2000), estimatedResetAt: "never" }] },
  ]) {
    save([{ ...valid, ...invalid }]);
    expect(() => loadUsageDatasets([file])).toThrow("expected a generated usage-data.json");
  }
});

test("the five-minute disk cache preserves older points, refreshes the current reading and never renews a failed window", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "plan-balance-cache-"));
  const start = Date.parse(reset);
  const historyRequests: string[] = [];
  let shortUsed = 20;
  let refresh = false;
  const fixture = whamFixture((params) => {
    const window = params.get("window_minutes")!;
    historyRequests.push(window);
    if (!refresh) return Response.json({ data_as_of: earlier, points: [rawPoint(earlier, 7777)], next_cursor: null });
    if (window === "300") return Response.json({ data_as_of: later, points: [rawPoint(later, 8765)] });
    if (!params.has("cursor")) return Response.json({ data_as_of: later, points: [rawPoint(later, 1111)], next_cursor: "incomplete" });
    return new Response(null, { status: 503 });
  }, () => shortUsed);
  try {
    const counts: number[] = [];
    const load = (offset: number) => loadWhamAnalytics({
      ...options, cacheDir, baseUrl: fixture.baseUrl, now: start + offset, onRequestsComplete: (n) => counts.push(n),
    });
    const first = (await load(0))!.planLimitBalanceHistory!;
    expect(first[0].currentRemainingBasisPoints).toBe(8000);
    const files = readdirSync(cacheDir);
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect(file).toMatch(/^plan-balance-v1-[0-9a-f]{64}\.json\.zst$/);
      const path = join(cacheDir, file);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      const text = Bun.zstdDecompressSync(readFileSync(path)).toString();
      expect(text).not.toContain("fixture-account");
      expect(text).not.toContain("fixture-token");
      expect(text).not.toContain(fixture.baseUrl);
    }
    shortUsed = 41;
    const fresh = (await load(299_999))!.planLimitBalanceHistory!;
    expect(historyRequests).toHaveLength(2);
    expect(fresh[0]).toEqual({ ...first[0], currentRemainingBasisPoints: 5900, capturedAt: new Date(start + 299_999).toISOString() });
    refresh = true;
    const expired = (await load(300_000))!;
    expect(expired.error).toContain("503");
    const [short, weekly] = expired.planLimitBalanceHistory!;
    expect(short.points).toEqual([point(earlier, 7777), point(later, 8765)]);
    expect(short.capturedAt).toBe(new Date(start + 300_000).toISOString());
    expect(weekly).toEqual(first[1]);
    const next = (await load(301_000))!;
    expect(next.planLimitBalanceHistory?.[0].points).toEqual(short.points);
    expect(next.planLimitBalanceHistory?.[1]).toEqual(weekly);
    expect(historyRequests.filter((window) => window === "300")).toHaveLength(2);
    expect(historyRequests.filter((window) => window === "10080")).toHaveLength(5);
    expect(counts).toEqual([7, 5, 8, 7]);
    expect(fixture.requests.filter((request) => new URL(request.url).pathname.endsWith("/wham/usage"))).toHaveLength(4);
  } finally {
    fixture.stop();
  }
});

test("plan balance cache is isolated by account and endpoint and skipped for unscoped or offline data", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "plan-balance-scope-"));
  const respond = () => Response.json({ data_as_of: later, points: [rawPoint(later, 3456)] });
  const a = whamFixture(respond);
  const b = whamFixture(respond);
  try {
    const args = { ...options, cacheDir, baseUrl: a.baseUrl };
    await loadWhamAnalytics(args);
    await loadWhamAnalytics({ ...args, baseUrl: a.baseUrl + "/" });
    expect(a.requests).toHaveLength(12);
    expect((await loadWhamAnalytics({ ...args, noApi: true }))?.planLimitBalanceHistory).toBeUndefined();
    const analyticsJson = join(mkdtempSync(join(tmpdir(), "plan-balance-import-")), "analytics.json");
    writeFileSync(analyticsJson, JSON.stringify({ plan_limit_balance_history: { window_minutes: 300, points: [] } }));
    expect((await loadWhamAnalytics({ ...args, analyticsJson }))?.planLimitBalanceHistory?.[0].points).toEqual([]);
    expect(a.requests).toHaveLength(12);
    expect((await loadWhamAnalytics({ ...args, sections: ["summary"] }))?.planLimitBalanceHistory).toBeUndefined();
    await loadWhamAnalytics({ ...args, auth: { ...options.auth, accountId: undefined } });
    expect(readdirSync(cacheDir)).toHaveLength(2);
    await loadWhamAnalytics({ ...args, auth: { ...options.auth, accountId: "another-account" } });
    await loadWhamAnalytics({ ...args, baseUrl: b.baseUrl });
    expect(readdirSync(cacheDir)).toHaveLength(6);
    expect(a.requests.filter((request) => new URL(request.url).pathname === route)).toHaveLength(6);
    expect(b.requests.filter((request) => new URL(request.url).pathname === route)).toHaveLength(2);
    for (const file of readdirSync(cacheDir)) writeFileSync(join(cacheDir, file), "broken compressed data");
    expect((await loadWhamAnalytics(args))?.planLimitBalanceHistory).toHaveLength(2);
    expect(a.requests.filter((request) => new URL(request.url).pathname === route)).toHaveLength(8);
    expect((await loadWhamAnalytics({ ...args, cacheDir: analyticsJson }))?.planLimitBalanceHistory).toHaveLength(2);
  } finally {
    a.stop();
    b.stop();
  }
});
