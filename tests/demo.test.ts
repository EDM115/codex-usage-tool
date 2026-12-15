import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildDemoDataset, serializeDemoDataset } from "../scripts/generate-demo";
import {
  auditRangeData,
  buildContextAudit,
  buildDelegationAudit,
  buildHeadroomAudit,
  buildToolAudit,
  buildTurnTimingIndex,
} from "../src/local-audit-report";
import { paymentDateTotals, paymentMonthTotals } from "../src/payments";
import { buildCombinedPlatformUsage } from "../src/platform-combined";
import { PLATFORM_CAPABILITIES, platformTokenMeasures } from "../src/platform-data";
import { bundledPricingCatalog } from "../src/pricing";
import { renderReportHtml } from "../src/report-html";
import { creditSeries, timingSeries } from "../src/report-observations";
import {
  platformSeries,
  renderPlatformCoverageSvg,
  summarizePlatformForReport,
} from "../src/report-platform";
import { buildRoiMetrics } from "../src/report-runtime";
import { loadUsageDatasets } from "../src/usage-json";

const DEMO_PATH = resolve("demo.json");

test("demo fixture is fresh, portable, complete, coherent and safe to share", async () => {
  const dataset = await buildDemoDataset();
  const serialized = serializeDemoDataset(dataset);

  expect(readFileSync(DEMO_PATH, "utf8")).toBe(serialized);
  expect(loadUsageDatasets([DEMO_PATH])).toEqual([dataset]);
  expect(dataset.schemaVersion).toBe(4);
  expect(dataset.generatedAt).toBe("2026-12-01T22:00:00.000Z");
  expect(dataset.sourceMode).toBe("hybrid");
  expect(dataset.daily.at(0)?.date).toBe("2026-01-01");
  expect(dataset.daily.at(-1)?.date).toBe("2026-12-01");
  expect(dataset.daily).toHaveLength(335);
  expect(dataset.weekly.length).toBeGreaterThanOrEqual(39);

  expect(dataset.codexHomes).toHaveLength(2);
  expect(dataset.sources).toHaveLength(2);
  expect(dataset.sources.every((source) => source.status === "complete")).toBe(true);
  expect(dataset.sources.every((source) => source.path?.startsWith("demo/"))).toBe(true);
  expect(dataset.local.coverage).toEqual({
    status: "complete",
    discoveredFiles: 335,
    parsedFiles: 335,
    failedFiles: 0,
    malformedLines: 0,
    missingRoots: [],
  });
  expect(dataset.local.cache.version).toBeGreaterThan(0);
  expect(dataset.local.cache.hits).toBeGreaterThan(0);
  expect(dataset.local.cache.reusedBytes).toBeGreaterThan(0);
  expect(dataset.local.merge).toEqual({
    duplicateEvents: 0,
    duplicateSources: 0,
    legacyOverlaps: 0,
  });

  expect(new Set(dataset.local.modelUsage.map((row) => row.model)).size).toBeGreaterThanOrEqual(4);
  for (const model of [
    "gpt-5.6-luna",
    "gpt-5.6-terra",
    "gpt-5.6-sol",
    "gpt-6-astra",
    "gpt-6-luna",
    "gpt-6-sol",
  ])
    expect(dataset.local.modelUsage.some((row) => row.model === model)).toBe(true);
  expect(
    new Set(
      dataset.local.modelUsage.flatMap((row) => row.serviceTiers.map((tier) => tier.serviceTier)),
    ),
  ).toEqual(new Set(["default", "priority", "ultrafast"]));
  const efforts = new Set(
    dataset.local.modelUsage.flatMap((row) => row.reasoningEfforts.map((effort) => effort.effort)),
  );
  expect(efforts).toEqual(new Set(["low", "medium", "high", "xhigh"]));
  expect(dataset.local.capabilityEvents.some((event) => event.kind === "skill")).toBe(true);
  expect(dataset.local.capabilityEvents.some((event) => event.kind === "plugin")).toBe(true);
  const capabilityCountByName = new Map<string, number>();
  for (const event of dataset.local.capabilityEvents) {
    const key = `${event.kind}:${event.name}`;
    capabilityCountByName.set(key, (capabilityCountByName.get(key) ?? 0) + 1);
  }
  const capabilityCounts = [...capabilityCountByName.values()];
  expect(Math.min(...capabilityCounts)).toBe(1);
  expect(Math.max(...capabilityCounts)).toBe(36);
  expect(dataset.local.distinctSessions).toBeGreaterThan(20);
  expect(dataset.local.attribution.model.completeTokens).toBe(
    dataset.local.attribution.totalTokens,
  );
  expect(dataset.local.attribution.model.certainTokens).toBeLessThan(
    dataset.local.attribution.model.completeTokens,
  );
  expect(dataset.local.attribution.reasoningEffort.completeTokens).toBeGreaterThan(0);
  expect(dataset.local.attribution.reasoningEffort.certainTokens).toBeLessThan(
    dataset.local.attribution.reasoningEffort.completeTokens,
  );

  expect(dataset.summary.cachedInputTokens).toBeGreaterThan(0);
  expect(dataset.summary.unattributedTokens).toBeGreaterThan(0);
  expect(dataset.summary.cacheSavingsUsd).toBeGreaterThan(0);
  expect(dataset.summary.estimatedCostUsd).toBeGreaterThan(0);
  expect(dataset.analytics?.bySurface.map((row) => row.surface)).toEqual([
    "Desktop App",
    "Vscode",
    "Sdk",
    "Work Web",
    "GitHub Code Review",
    "Exec",
    "Cli",
  ]);
  const attribution = dataset.analytics!.dailyTokenUsageBreakdown!.data.flatMap(
    (day) => day.attribution ?? [],
  );
  const share = (field: "threadSource" | "turnTrigger" | "model" | "surface", key: string) =>
    attribution.filter((row) => row[field] === key).reduce((sum, row) => sum + row.value, 0) /
    attribution.reduce((sum, row) => sum + row.value, 0);
  expect(new Set(attribution.map((row) => row.threadSource))).toEqual(
    new Set([
      "user",
      "subagent",
      "guardian_review",
      "memory_consolidation",
      "guardian_classifier",
      "thread_description",
      "thread_title",
    ]),
  );
  expect(new Set(attribution.map((row) => row.turnTrigger))).toEqual(
    new Set([
      "composer",
      "edit_user_message",
      "memory_consolidation",
      "user",
      "guardian_review",
      "queue",
      "guardian_classifier",
      "thread_description",
      "thread_title",
    ]),
  );
  expect(new Set(attribution.map((row) => row.surface))).toEqual(
    new Set(["desktop_app", "vscode", "sdk", "work_web", "github_code_review", "exec", "cli"]),
  );
  expect(share("threadSource", "user")).toBeCloseTo(0.75, 2);
  expect(share("threadSource", "subagent")).toBeCloseTo(0.15, 2);
  expect(share("surface", "desktop_app")).toBeCloseTo(0.85, 2);
  expect(share("turnTrigger", "composer")).toBeCloseTo(0.95, 2);
  expect(share("model", "codex-auto-review")).toBeCloseTo(0.04, 2);
  expect(dataset.analytics?.byModel.some((row) => row.model === "codex-auto-review")).toBe(true);
  for (const day of dataset.analytics!.workspaceUsageCounts!.data) {
    expect(day.clients.reduce((sum, row) => sum + Number(row.turns), 0)).toBe(day.totals.turns);
    expect(day.models.reduce((sum, row) => sum + Number(row.turns), 0)).toBe(day.totals.turns);
  }
  expect(dataset.analytics?.byModelVariants.map((row) => row.speed)).toEqual(
    expect.arrayContaining(["standard", "fast"]),
  );
  expect(dataset.analytics?.tasks?.currentCount).toBeGreaterThan(0);
  expect(dataset.analytics?.tasks?.archivedCount).toBeGreaterThan(0);
  expect(dataset.analytics?.tasks?.pullRequests.total).toBeGreaterThan(0);
  expect(dataset.analytics?.tasks?.diffStats.linesAdded).toBeGreaterThan(0);
  expect(
    dataset.analytics?.dailyTokenUsageBreakdown?.data.at(-1)?.attribution?.length,
  ).toBeGreaterThan(0);
  expect(
    dataset.analytics?.planLimitHistory?.periods.some((period) => period.windowMinutes === 300),
  ).toBe(true);
  expect(
    dataset.analytics?.planLimitHistory?.periods.some((period) => period.windowMinutes === 10080),
  ).toBe(true);
  for (const period of dataset.analytics!.planLimitHistory!.periods) {
    expect(period.usedBasisPoints).not.toBeNull();
    for (const breakdown of period.breakdowns ?? [])
      expect(breakdown.rows.reduce((sum, row) => sum + row.basisPoints, 0)).toBe(
        period.usedBasisPoints ?? 0,
      );
  }
  const balances = dataset.analytics!.planLimitBalanceHistory!;
  const usage = dataset.analytics!.usage!;
  const limits = usage.rateLimit!;
  expect(balances.map((history) => history.windowMinutes)).toEqual([300, 10080]);
  for (const history of balances) {
    const fiveHour = history.windowMinutes === 300;
    const usedPercent = fiveHour ? limits.primaryUsedPercent : limits.secondaryUsedPercent;
    const resetAt = fiveHour ? limits.primaryResetAt : limits.secondaryResetAt;
    expect(history.capturedAt).toBe(dataset.generatedAt);
    expect(history.currentRemainingBasisPoints).toBe((100 - usedPercent!) * 100);
    expect(history.points.at(-1)).toMatchObject({
      observedAt: history.dataAsOf,
      estimatedResetAt: new Date(resetAt! * 1_000).toISOString(),
      planType: usage.planType,
      remainingBasisPoints: history.currentRemainingBasisPoints,
    });
    const resets = [...new Set(history.points.map((point) => Date.parse(point.estimatedResetAt!)))];
    expect(resets.length).toBeGreaterThan(1);
    for (let index = 1; index < resets.length; index++)
      expect(resets[index] - resets[index - 1]).toBe(history.windowMinutes * 60_000);
  }
  expect(dataset.analytics?.pluginUsage?.data.length).toBeGreaterThan(0);
  expect(dataset.analytics?.skillUsage?.data.length).toBeGreaterThan(0);
  expect(dataset.analytics?.topChats?.chats.length).toBeGreaterThan(0);
  expect(dataset.local.events?.some((event) => event.cyberAccessProgram === "daybreak_blue")).toBe(
    true,
  );
  expect(dataset.local.events?.some((event) => event.cyberAccessProgram === "daybreak_red")).toBe(
    true,
  );

  const fullMonths = dataset.daily.filter((day) => day.date < "2026-09-01");
  const peakByMonth = new Map<string, number>();
  for (const day of fullMonths)
    peakByMonth.set(
      day.date.slice(0, 7),
      Math.max(peakByMonth.get(day.date.slice(0, 7)) ?? 0, day.totalTokens),
    );
  const monthlyPeaks = [...peakByMonth.values()];
  expect(monthlyPeaks.every((peak, index) => index === 0 || peak > monthlyPeaks[index - 1])).toBe(
    true,
  );
  expect(Math.max(...dataset.daily.map((day) => day.totalTokens))).toBeLessThan(275_000_000);
  expect(dataset.profile?.summary.lifetimeTokens).toBeGreaterThan(32_000_000_000);
  expect(dataset.profile?.summary.lifetimeTokens).toBeLessThan(34_000_000_000);

  const sum = <K extends "totalTokens" | "cachedInputTokens">(key: K) =>
    dataset.daily.reduce((total, day) => total + day.localTokens[key], 0);
  expect(dataset.summary.localKnownTokens).toBe(sum("totalTokens"));
  expect(dataset.summary.cachedInputTokens).toBe(sum("cachedInputTokens"));
  expect(dataset.summary.estimatedCostUsd).toBeCloseTo(
    dataset.daily.reduce((total, day) => total + day.estimatedCostUsd, 0),
    8,
  );
  expect(dataset.weekly.reduce((total, week) => total + week.localTokens.totalTokens, 0)).toBe(
    dataset.summary.localKnownTokens,
  );
  expect(
    dataset.daily.some(
      (day) =>
        day.localTokens.inputTokens - day.localTokens.cachedInputTokens > 0 &&
        day.localTokens.outputTokens - day.localTokens.reasoningOutputTokens > 0 &&
        day.localTokens.reasoningOutputTokens > 0,
    ),
  ).toBe(true);

  const payments = paymentMonthTotals(dataset.payments);
  expect(Object.keys(payments).at(0)).toBe("2025-12");
  expect(payments).toEqual({
    "2025-12": 24,
    "2026-01": 24,
    "2026-02": 100,
    "2026-03": 100,
    "2026-04": 100,
    "2026-05": 200,
    "2026-06": 200,
    "2026-07": 200,
    "2026-08": 200,
    "2026-09": 200,
    "2026-10": 200,
    "2026-11": 200,
    "2026-12": 200,
  });
  expect(dataset.payments.sources.map((source) => source.kind)).toEqual(["api", "json"]);
  expect(Object.keys(dataset.payments.overrides)).toContain("2026-06");
  const roi = buildRoiMetrics(
    dataset.daily,
    paymentDateTotals(dataset.payments),
    "2025-12-01",
    "2026-12-01",
  );
  expect(
    roi.monthly
      .filter((month) => month.month >= "2026-01")
      .every((month) => month.status === "positive"),
  ).toBe(true);
  expect(roi.monthly).toHaveLength(13);
  expect(roi.monthly[0]).toMatchObject({
    month: "2025-12",
    estimatedApiValue: 0,
    status: "negative",
  });
  expect(roi.monthly.slice(1).every((month) => month.estimatedApiValue > 0)).toBe(true);
  expect(roi.monthly.at(-1)).toMatchObject({ month: "2026-12", status: "positive" });
  expect(
    roi.monthly.find((month) => month.month === "2026-11")?.conventionalRoiPercent,
  ).toBeGreaterThan(100);
  expect(roi.monthly.find((month) => month.month === "2026-06")?.estimatedApiValue).toBeGreaterThan(
    roi.monthly.find((month) => month.month === "2026-05")!.estimatedApiValue,
  );

  expect(dataset.themeChoice).toBe("EDM115");
  expect(dataset.availableThemes.length).toBeGreaterThan(20);
  const html = renderReportHtml(dataset);
  for (const marker of [
    "Usage breakdown",
    "Return on investment",
    "Overall mode mix",
    "Input details",
    "Output details",
    "Models",
    "Skills &amp; plugins",
    "Surfaces",
    "Portable sources",
  ]) {
    expect(html).toContain(marker);
  }
  expect(html).toContain("2025-12");
  expect(html).toContain("2026-06");

  for (const forbidden of [
    /C:\\\\Users\\\\/i,
    /access[_-]?token/i,
    /refresh[_-]?token/i,
    /account[_-]?id/i,
    /invoice[_-]?(?:id|url)/i,
    /auth\.json/i,
    /sk-[a-z0-9_-]+/i,
    /@[a-z0-9.-]+\.[a-z]{2,}/i,
  ]) {
    expect(serialized).not.toMatch(forbidden);
  }
});

test("the last 30 demo days drive Platform, wallet, and local audit report views", async () => {
  const dataset = await buildDemoDataset();
  const from = "2026-11-02";
  const to = "2026-12-01";
  const platform = dataset.platform!;
  const recent = platform.activity.filter((row) => row.date >= from);
  expect(new Set(recent.map((row) => row.capability))).toEqual(new Set(PLATFORM_CAPABILITIES));
  expect(platform.coverage).toContainEqual({
    kind: "activity",
    capability: "hosted_containers",
    source: "import",
    from: "2026-06-02",
    to,
    retrievedAt: dataset.generatedAt,
  });
  expect(platform.coverage.every((window) => window.source === "import")).toBe(true);
  expect(platform.scope).toBeUndefined();
  expect(platform.costs.every(({ currency }) => currency === "USD")).toBe(true);
  expect(platform.costs.some(({ date, amount }) => date >= from && amount < 0)).toBe(true);
  const completions = recent.filter((row) => row.capability === "completions");
  expect(new Set(completions.map(({ dimensions }) => dimensions.serviceTier))).toEqual(
    new Set(["default", "priority", "batch", "flex", "ultrafast", "data-sharing-incentive-tier"]),
  );
  expect(
    completions.some(
      ({ dimensions }) =>
        dimensions.model === "chat-latest" && dimensions.apiSource === "chat_completions",
    ),
  ).toBe(true);
  expect(completions.some(({ metrics }) => metrics.input_cached_tokens === 0)).toBe(true);
  expect(
    completions.some(
      ({ metrics }) =>
        metrics.input_cache_write_30m_tokens > 0 && metrics.input_cache_write_12h_tokens > 0,
    ),
  ).toBe(true);
  expect(recent.some(({ dimensions }) => dimensions.model === "gpt-image-2.6-flare")).toBe(true);
  for (const { metrics } of completions) {
    const measures = platformTokenMeasures(metrics);
    expect(
      metrics.input_uncached_tokens + (measures.cached ?? 0) + (measures.cacheWrite ?? 0),
    ).toBe(measures.input!);
    expect(measures.reasoning!).toBeLessThan(measures.output!);
  }
  const summarized = summarizePlatformForReport(platform, bundledPricingCatalog());
  const charts = platformSeries(summarized, from, to);
  expect(charts.every((chart) => chart.points.length > 0)).toBe(true);
  expect(charts.find(({ name }) => name === "platform-cost-usd")?.billedTotal).toBeCloseTo(
    platform.costs
      .filter(({ date }) => date >= from)
      .reduce((total, { amount }) => total + amount, 0),
    8,
  );
  expect(
    charts
      .find(({ name }) => name === "platform-tokens")
      ?.points.some((point) => point.detail?.includes("Complimentary tokens")),
  ).toBe(true);
  expect(renderPlatformCoverageSvg(summarized, from, to, dataset.theme)).toMatch(
    /hosted containers[^<]+Source · import/,
  );
  const combined = buildCombinedPlatformUsage(dataset);
  expect(combined.withheldDates).toEqual([]);
  expect(combined.daily.at(-1)?.totalTokens).toBe(
    dataset.daily.at(-1)!.totalTokens + combined.contributions[to].breakdown.totalTokens,
  );

  const credits = creditSeries(dataset, from, to);
  expect(credits.map(({ unit }) => unit)).toEqual(["credits", "USD", "USD"]);
  expect(credits.every(({ points }) => points.length >= 5)).toBe(true);
  expect(Number(dataset.analytics?.usage?.credits?.balance)).toBe(credits[0].points.at(-1)!.value);

  const audit = auditRangeData(dataset, from, to);
  const turnFacts = audit.facts.filter((fact) => fact.kind === "turn");
  const turns = buildTurnTimingIndex(turnFacts).overall;
  expect(turns.total?.outcomes.completed).toBeGreaterThan(20);
  expect(turns.total?.outcomes.failed).toBeGreaterThan(0);
  expect(turns.total?.outcomes.interrupted).toBeGreaterThan(0);
  expect(turns.total?.duration.count).toBeLessThan(turns.total!.total);
  expect(turns.byEffort.get("xhigh")?.firstToken.count).toBeGreaterThan(0);
  expect(turns.byServiceTier.get("ultrafast")?.duration.count).toBeGreaterThan(0);
  expect(turns.byCyberProgram.get("daybreak_blue")?.duration.count).toBeGreaterThan(0);
  expect(turns.byCyberProgram.get("daybreak_red")?.duration.count).toBeGreaterThan(0);
  const speed = timingSeries(
    dataset.local.timingSamples!,
    from,
    to,
    "daily",
    dataset.local.auditFacts,
  );
  expect(speed.map(({ name }) => name)).toEqual(["assistant-message-speed", "turn-output-rate"]);
  expect(speed[0].summary).toMatch(/recorded messages timed/);
  expect(speed[1].summary).toMatch(/median to first token/);
  const tools = buildToolAudit(
    audit.facts.filter((fact) => fact.kind === "tool"),
    turnFacts,
  );
  expect(tools.busyShare).toBeGreaterThan(0);
  expect(
    tools.rows.some(
      ({ outcomes, duration }) => outcomes.failure && outcomes.unknown && duration.count,
    ),
  ).toBe(true);
  const context = buildContextAudit(
    audit.facts.filter((fact) => fact.kind === "context"),
    audit.facts.filter((fact) => fact.kind === "compaction"),
  );
  expect(context.bins.every(({ count }) => count > 0)).toBe(true);
  expect(context.compactions).toBeGreaterThan(0);
  expect(
    buildHeadroomAudit(audit.facts.filter((fact) => fact.kind === "headroom")).some(
      ({ windowMinutes, samples }) => windowMinutes === 10_080 && samples > 1,
    ),
  ).toBe(true);
  const threadTokens = new Map<string, number>();
  for (const { threadId, breakdown } of audit.events())
    threadTokens.set(threadId, (threadTokens.get(threadId) ?? 0) + breakdown.totalTokens);
  const families = buildDelegationAudit(dataset.local.delegationEdges!, threadTokens);
  expect(
    families.some(
      ({ directChildren, descendants, descendantTokens }) =>
        directChildren < descendants && descendantTokens > 0,
    ),
  ).toBe(true);
  expect(audit.events().length).toBeGreaterThan(30);
});
