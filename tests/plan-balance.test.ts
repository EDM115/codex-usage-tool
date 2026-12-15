import { expect, test } from "bun:test";

import { buildDemoDataset } from "../scripts/generate-demo";
import { filterWhamAnalyticsRange, mergeWhamAnalyticsSnapshots } from "../src/analytics-api";
import { planBalanceSources, renderPlanBalanceSvg, samplePlanBalance } from "../src/plan-balance";
import { renderExtendedChartSvgs } from "../src/render-extended";
import { renderReportHtml } from "../src/report-html";
import { parseSections } from "../src/sections";
import type { WhamPlanLimitBalanceHistory } from "../src/types";

const start = Date.parse("2026-11-29T22:00:00Z");
const at = (hours: number) => new Date(start + hours * 3600000).toISOString();
const history: WhamPlanLimitBalanceHistory = {
  windowMinutes: 300,
  capturedAt: at(63),
  currentRemainingBasisPoints: 6789,
  dataAsOf: at(60),
  points: [
    { observedAt: at(0), estimatedResetAt: at(2), remainingBasisPoints: 0, planType: "plus" },
    { observedAt: at(4), estimatedResetAt: at(9), remainingBasisPoints: 8750, planType: "plus" },
    { observedAt: at(60), estimatedResetAt: at(65), remainingBasisPoints: 4567, planType: "pro" },
  ],
};

test("plan samples carry balances through confirmed resets and keep the latest allowance separate from pending history", () => {
  const series = samplePlanBalance(history, "", "")!;
  expect(series.bars).toHaveLength(64);
  expect(series.bars.slice(0, 5).map((bar) => bar.value)).toEqual([0, 0, 100, 100, 87.5]);
  expect(series.bars.slice(-4).map((bar) => bar.value)).toEqual([45.67, null, null, null]);
  expect(series.resets).toEqual([Date.parse(at(2))]);
  expect(series.inferredResets).toEqual([]);
  expect(series.value).toBe(67.89);
  const revised = { ...history, points: [history.points[0], { ...history.points[1], estimatedResetAt: at(2 + 1 / 60) }] };
  expect(samplePlanBalance(revised, "", "")?.resets).toEqual([]);
  expect(samplePlanBalance({ ...history, currentRemainingBasisPoints: undefined }, "", "")?.value).toBe(45.67);
});

test("date filters use the balance at the boundary, with no future readings in the headline", () => {
  const series = samplePlanBalance(history, "2026-11-30", "2026-11-30")!;
  expect(series.bars[0]).toMatchObject({ restored: true, value: 100 });
  expect(series.value).toBe(87.5);
  expect(series.current).toBe(false);
  expect(samplePlanBalance(history, "", "2026-11-28")).toBeNull();
  expect(samplePlanBalance(history, "2026-12-03", "")).toBeNull();
  const single = samplePlanBalance({ windowMinutes: 300, points: [history.points[0]], dataAsOf: null }, "", "")!;
  expect(single.bars).toHaveLength(1);
  expect(single.value).toBe(0);
});

test("weekly balances close on Sundays and cumulative usage restarts at resets", () => {
  const weekly = samplePlanBalance(history, "", "", "weekly")!;
  expect(weekly.bars.map(({ value }) => value)).toEqual([0, 45.67]);
  expect(weekly.bars[0].time).toBe(Date.parse("2026-11-29T23:59:59.999Z"));
  const used = samplePlanBalance(history, "", "", "cumulative")!;
  expect(used.bars.slice(0, 5).map(({ value }) => value)).toEqual([100, 100, 0, 0, 12.5]);
  expect(used.bars.at(-1)?.value).toBeNull();
  expect(used.value).toBeCloseTo(32.11);
});

test("early increases mark inferred resets at the first higher reading, without backdating a full allowance", async () => {
  const { theme, analytics } = await buildDemoDataset();
  const points = [7200, 9900, 9910, 9500, 9940, 9700, 10000].map((remainingBasisPoints, i) => ({
    observedAt: at(i), estimatedResetAt: at(i < 1 ? 50 : 54), remainingBasisPoints, planType: i === 6 ? "pro" : "plus",
  }));
  const weekly = { ...history, windowMinutes: 10080 as const, points };
  const series = samplePlanBalance(weekly, "", "")!;
  expect(series.inferredResets).toEqual([
    { time: Date.parse(at(1)), before: 72, after: 99 },
    { time: Date.parse(at(4)), before: 95, after: 99.4 },
  ]);
  expect(series.bars.slice(0, 2).map((bar) => bar.value)).toEqual([72, 99]);
  expect(series.resets).toEqual([]);
  expect(samplePlanBalance(weekly, "2026-11-30", "2026-11-30")!.inferredResets).toEqual(series.inferredResets.slice(1));
  const source = planBalanceSources({ ...analytics!, planLimitBalanceHistory: [weekly] })[0];
  for (const mode of ["daily", "weekly", "cumulative"] as const) {
    const data = samplePlanBalance(weekly, "", "", mode)!;
    const svg = renderPlanBalanceSvg(source, data, theme, { interactive: true });
    if (mode === "weekly") expect(svg.match(/>Global reset<\/text>/g)).toHaveLength(2);
    else expect(svg).toContain(">Global reset ×2</text>");
    expect(svg).toContain("Global reset (inferred) · 72% → 99%");
    expect(svg.match(/stroke-dasharray="1 3"/g)).toHaveLength(2);
  }
});

test("the full picker range stays visible before and after the readings in every chart mode", async () => {
  const { theme, analytics } = await buildDemoDataset();
  const source = planBalanceSources({ ...analytics!, planLimitBalanceHistory: [history] })[0];
  for (const mode of ["daily", "cumulative", "weekly"] as const) {
    const series = samplePlanBalance(history, "2026-11-16", "2026-12-13", mode)!;
    expect(series.start).toBe(Date.parse("2026-11-16T00:00:00Z"));
    expect(series.end).toBe(Date.parse("2026-12-13T23:59:59.999Z"));
    expect(series.bars[0]).toMatchObject({ value: null, pending: false, since: null });
    expect(series.bars.at(-1)).toMatchObject({ value: null, pending: false, since: null });
    expect(series.bars.some((bar) => bar.value !== null)).toBe(true);
    const svg = renderPlanBalanceSvg(source, series, theme, { interactive: true, style: "area" });
    expect(svg).toContain('data-value="No data"');
    expect(svg).not.toContain('d="M20 ');
    expect(svg).not.toContain("NaN");
    if (mode === "weekly") expect(series.bars.map(({ value }) => value)).toEqual([null, 0, 45.67, null]);
    else expect(svg).toContain("<pattern");
  }
});

test("an entirely uncovered range keeps its axes and no reading is treated as zero or pending", async () => {
  const { theme, analytics } = await buildDemoDataset();
  const source = planBalanceSources({ ...analytics!, planLimitBalanceHistory: [history] })[0];
  for (const day of ["2026-09-10", "2027-01-02"]) {
    const series = samplePlanBalance(history, day, day)!;
    expect(series.value).toBeNull();
    expect(series.bars.every((bar) => bar.value === null && !bar.pending)).toBe(true);
    const svg = renderPlanBalanceSvg(source, series, theme, { style: "area" });
    expect(svg).toContain("No balance history");
    expect(svg).toContain("Selected dates");
    expect(svg).not.toContain("<path");
    expect(svg).not.toContain("<pattern");
  }
});

test("saved weeks outside a later API response stay selectable across date ranges and exports", async () => {
  const dataset = await buildDemoDataset();
  const snapshot = (day: string, remainingBasisPoints: number) => {
    const observedAt = day + "T12:00:00Z";
    return {
      ...dataset.analytics!, accountId: "a",
      planLimitBalanceHistory: [{
        windowMinutes: 10080 as const, dataAsOf: observedAt, capturedAt: observedAt,
        points: [{ observedAt, remainingBasisPoints, planType: "pro", estimatedResetAt: null }],
      }],
    };
  };
  const merged = mergeWhamAnalyticsSnapshots([snapshot("2027-01-02", 3000), snapshot("2026-11-01", 5000), snapshot("2026-10-01", 8000)]);
  const filtered = filterWhamAnalyticsRange(merged, "2027-01-01", "2027-01-02")!;
  const source = planBalanceSources(filtered)[0];
  const all = samplePlanBalance(source.history, "", "")!;
  expect(all.bars.length).toBeGreaterThan(64);
  expect(all.bars[0].value).toBe(80);
  expect(all.value).toBe(30);
  const historic = samplePlanBalance(source.history, "2026-10-31", "2026-11-03")!;
  expect(historic.bars[0].value).toBe(80);
  expect(historic.value).toBe(50);
  const svg = renderPlanBalanceSvg(source, historic, dataset.theme);
  expect(svg).toContain("Selected dates · Oct 31");
  expect(svg).toContain("Nov 3");
  expect(svg).not.toContain("30% remaining");
  expect(samplePlanBalance(source.history, "", "", "weekly")!.bars).toHaveLength(14);
});

test("plan chart exports keep windows and accounts separate and honor section selection", async () => {
  const dataset = await buildDemoDataset();
  const analytics = dataset.analytics!;
  dataset.analytics = {
    ...analytics,
    accounts: [
      { ...analytics, accountLabel: "A & B", planLimitBalanceHistory: [history] },
      { ...analytics, accountLabel: "<Other>" },
    ],
  };
  expect(parseSections("plan-usage")).toContain("plan-balance");
  const exports = renderExtendedChartSvgs(dataset, ["plan-balance"]);
  expect(exports.map((item) => item.name)).toEqual(["plan-balance-5h-account-1", "plan-balance-5h-account-2", "plan-balance-weekly-account-2"]);
  expect(exports[0].svg).toContain("A &amp; B");
  expect(exports[0].svg).toContain(`fill="${dataset.theme.colors.accent}"`);
  expect(exports[0].svg).toContain('stroke-dasharray="3 3"');
  expect(exports[0].svg).toContain("<pattern");
  expect(exports[0].svg).not.toContain('class="hit"');
  expect(exports[1].svg).toContain("&lt;Other&gt;");
  const selected = renderReportHtml(dataset, ["plan-balance"]);
  expect(selected).toContain('value="balance"');
  expect(selected).toContain('id="planWindow"');
  expect(selected).not.toContain('id="accountLimits"');
  const excluded = renderReportHtml(dataset, ["limits-model"]);
  expect(excluded).not.toContain('"planLimitBalanceHistory"');
  expect(excluded).not.toContain('id="planBalances"');
  const source = planBalanceSources(dataset.analytics)[0];
  const series = samplePlanBalance(source.history, "", "")!;
  const switched = { ...dataset.theme, colors: { ...dataset.theme.colors, accent: "#345678" } };
  const area = renderPlanBalanceSvg(source, series, switched, { style: "area", interactive: true });
  expect(area).toContain('fill="#345678"');
  expect(area).toContain('stroke="#345678"');
  expect(area).toContain('fill-opacity=".22"');
  expect(area.match(/class="hit"/g)).toHaveLength(64);
  expect(area).toContain("Estimated full allowance at reset");
  expect(area).not.toContain("NaN");
  expect(area).not.toContain("undefined");
});

test("pointer focus selects the pressed reading across empty slots and keeps it for download after blur", async () => {
  const dataset = await buildDemoDataset();
  const html = renderReportHtml(dataset, ["plan-balance"]);
  const binding = html.slice(html.indexOf("    function bindChartTips"), html.indexOf("    function formatObservation"));
  const bind = new Function("document", `
    const chartKeyboardStatus = {};
    function bindTip() {}
    function hideTip() {}
    function positionTip() {}
    ${binding}
    return bindChartTips;
  `)({ activeElement: null });
  const targets = [undefined, "0", "4", undefined].map((barIndex) => ({
    dataset: { barIndex, tip: "reading" },
    hasAttribute: () => barIndex !== undefined,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 10 }),
  }));
  const svg: any = {
    dataset: {},
    querySelectorAll: () => targets,
    hasAttribute: () => svg.dataset.selectedIndex !== undefined,
    setAttribute() {},
  };
  let reading: unknown;
  bind(svg, (hit: unknown) => { reading = hit; });
  const pressed = { button: 0, target: targets[2] };
  svg.onpointerdown(pressed);
  svg.onfocus();
  expect(reading).toBe(pressed.target);
  svg.onclick(pressed);
  svg.onblur();
  expect(reading).toBe(pressed.target);
  expect(svg.dataset.selectedIndex).toBe("4");

  const source = planBalanceSources(dataset.analytics)[0];
  const series = samplePlanBalance(history, "", "")!;
  for (const style of ["bar", "area"] as const) {
    const exported = renderPlanBalanceSvg(source, series, dataset.theme, { style, selectedIndex: Number(svg.dataset.selectedIndex) });
    expect(exported).toContain('data-balance-value="">87.5% remaining');
    expect(exported).toContain('data-balance-caption="">Nov 30, 02:00 UTC');
    expect(exported).toContain("<circle");
  }
  svg.onclick({ target: targets[1] });
  expect(svg.dataset.selectedIndex).toBe("0");
  expect(renderPlanBalanceSvg(source, series, dataset.theme, { selectedIndex: 0 })).toContain('data-balance-value="">0% remaining');
  svg.onclick({ target: targets[1] });
  expect(svg.dataset.selectedIndex).toBeUndefined();
  expect(reading).toBeNull();
});
