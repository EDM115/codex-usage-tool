import { expect, test } from "bun:test";

import type { AuditFact } from "../src/local-audit";
import {
  auditReportRuntimeSource,
  auditRangeData,
  buildActivityAudit,
  buildContextAudit,
  buildDelegationAudit,
  buildHeadroomAudit,
  buildLocalActivityHeatmap,
  buildToolAudit,
  buildTurnAudit,
  renderLocalActivityHeatmapSvg,
  renderLocalAuditExports,
  renderLocalAuditSections,
  type AuditTokenEvent,
  type LocalAuditReportInput,
} from "../src/local-audit-report";
import { EDM115_THEME } from "../src/theme";

const end = Date.parse("2026-10-25T00:00:05.000Z");
const identity = (id: string, timestamp = end) => ({
  id,
  observedAt: new Date(timestamp).toISOString(),
  date: "2026-10-25",
  threadId: "thread-1",
});
const event = (
  threadId: string,
  totalTokens: number,
  timestamp: string,
  date = "2026-10-25",
): AuditTokenEvent => ({ threadId, timestamp, date, breakdown: { totalTokens } });

test("turn percentiles use only recorded timings and keep outcome counts by model and effort", () => {
  const rows = buildTurnAudit([
    {
      ...identity("t1"),
      kind: "turn",
      turnId: "1",
      model: "model",
      effort: "high",
      outcome: "completed",
      durationMs: 1_000,
      timeToFirstTokenMs: 100,
    },
    {
      ...identity("t2"),
      kind: "turn",
      turnId: "2",
      model: "model",
      effort: "high",
      outcome: "failed",
      durationMs: 3_000,
      timeToFirstTokenMs: 200,
    },
    {
      ...identity("t3"),
      kind: "turn",
      turnId: "3",
      model: "model",
      effort: "high",
      outcome: "interrupted",
    },
    {
      ...identity("t4"),
      kind: "turn",
      turnId: "4",
      model: "model",
      outcome: "failed",
      durationMs: 0,
    },
  ]);
  expect(rows).toEqual([
    {
      model: "model",
      effort: "high",
      outcomes: { completed: 1, failed: 1, interrupted: 1 },
      total: 3,
      firstToken: { count: 2, p50: 150, p90: 190 },
      duration: { count: 2, p50: 2_000, p90: 2_800 },
    },
    {
      model: "model",
      effort: "Unknown",
      outcomes: { completed: 0, failed: 1, interrupted: 0 },
      total: 1,
      firstToken: { count: 0, p50: null, p90: null },
      duration: { count: 1, p50: 0, p90: 0 },
    },
  ]);
});

test("browser turn timing aggregates raw samples over the model and overall, with independent effort, tier, and program groups", () => {
  const browser = new Function(
    `${auditReportRuntimeSource()}\nreturn typeof buildTurnTimingIndex === "function" ? { buildTurnTimingIndex, turnTimingServiceTier } : null;`,
  )();
  expect(browser).not.toBeNull();
  const turns = [
    {
      ...identity("t1"),
      kind: "turn",
      turnId: "1",
      model: "Model",
      effort: "high",
      serviceTier: "default",
      cyberAccessProgram: "standard",
      outcome: "completed",
      durationMs: 1_000,
      timeToFirstTokenMs: 100,
    },
    {
      ...identity("t2"),
      kind: "turn",
      turnId: "2",
      model: "model",
      effort: "high",
      serviceTier: "standard",
      cyberAccessProgram: "daybreak_blue",
      outcome: "failed",
      durationMs: 3_000,
    },
    {
      ...identity("t3"),
      kind: "turn",
      turnId: "3",
      model: "model",
      effort: "low",
      serviceTier: "priority",
      cyberAccessProgram: "standard",
      outcome: "interrupted",
      durationMs: 6_000,
      timeToFirstTokenMs: 400,
    },
    {
      ...identity("t4"),
      kind: "turn",
      turnId: "4",
      model: "other",
      serviceTier: "fast",
      outcome: "completed",
      durationMs: 100_000,
    },
    { ...identity("t5"), kind: "turn", turnId: "5", outcome: "interrupted" },
  ];
  const { byModel, overall } = browser.buildTurnTimingIndex(turns);
  const model = byModel.get("model");
  expect(model.total).toEqual({
    total: 3,
    outcomes: { completed: 1, failed: 1, interrupted: 1 },
    firstToken: { count: 2, p50: 250, p90: 370 },
    duration: { count: 3, p50: 3_000, p90: 5_400 },
  });
  expect(model.byEffort.get("high")).toMatchObject({
    total: 2,
    duration: { p50: 2_000, p90: 2_800 },
  });
  expect(model.byEffort.get("low")).toMatchObject({ total: 1, outcomes: { interrupted: 1 } });
  expect(model.byServiceTier.get(browser.turnTimingServiceTier("standard")).total).toBe(2);
  expect(model.byServiceTier.get(browser.turnTimingServiceTier("fast")).total).toBe(1);
  expect(model.byCyberProgram.get("standard")).toMatchObject({
    total: 2,
    duration: { p50: 3_500 },
  });
  expect(model.byCyberProgram.get("daybreak_blue").total).toBe(1);
  expect(overall.total).toMatchObject({ total: 5, duration: { count: 4, p50: 4_500 } });
  expect(overall.byEffort.get("unknown").total).toBe(2);
  expect(overall.byServiceTier.get("priority").total).toBe(2);
  expect(overall.byServiceTier.get("unknown").total).toBe(1);
  expect(overall.byCyberProgram.get("unknown").total).toBe(2);
});

test("tool wait uses recorded spans and wall share unions overlapping spans clipped to each turn", () => {
  const call = (
    id: string,
    outcome: "success" | "failure" | "unknown",
    start?: number,
    finish?: number,
  ): Extract<AuditFact, { kind: "tool" }> => ({
    ...identity(id),
    kind: "tool",
    turnId: "turn",
    tool: "shell",
    outcome,
    startedAtMs: start === undefined ? undefined : end + start,
    completedAtMs: finish === undefined ? undefined : end + finish,
  });
  const selected = [
    call("a", "success", -6_000, -2_000),
    call("b", "failure", -3_000, -1_000),
    call("c", "unknown"),
  ];
  const outside = { ...call("d", "success", -500, 300), date: "2026-10-26" };
  const turns: Extract<AuditFact, { kind: "turn" }>[] = [
    {
      ...identity("terminal"),
      kind: "turn",
      turnId: "turn",
      outcome: "completed",
      durationMs: 5_000,
    },
    {
      ...identity("untimed"),
      threadId: "thread-2",
      kind: "turn",
      turnId: "turn",
      outcome: "failed",
    },
    {
      ...identity("tool-free"),
      kind: "turn",
      turnId: "turn-2",
      outcome: "completed",
      durationMs: 10_000,
    },
    {
      ...identity("boundary-turn"),
      threadId: "thread-3",
      kind: "turn",
      turnId: "turn",
      outcome: "completed",
      durationMs: 5_000,
    },
  ];
  const result = buildToolAudit(selected, turns, [
    ...selected,
    outside,
    { ...call("incomplete", "unknown"), threadId: "thread-2" },
    { ...call("before-turn", "success", -6_000, -5_000), threadId: "thread-3" },
  ]);
  expect(result).toEqual({
    busyMs: 4_500,
    wallMs: 5_000,
    measuredTurns: 1,
    toolTurns: 3,
    busyShare: 90,
    rows: [
      {
        tool: "shell",
        outcomes: { success: 1, failure: 1, unknown: 1 },
        known: 2,
        total: 3,
        failureRate: 50,
        duration: { count: 2, p50: 3_000, p90: 3_800 },
      },
    ],
  });
});

test("context pressure counts 80% and full requests, and compactions use Monday weeks", () => {
  const contexts: Extract<AuditFact, { kind: "context" }>[] = [0, 50, 79, 80, 99, 100, 101].map(
    (inputTokens) => ({
      ...identity(`context-${inputTokens}`),
      kind: "context",
      inputTokens,
      windowTokens: 100,
    }),
  );
  const result = buildContextAudit(contexts, [
    { ...identity("sunday"), kind: "compaction" },
    { ...identity("monday"), date: "2026-11-02", kind: "compaction" },
  ]);
  expect(result.bins.map(({ count }) => count)).toEqual([1, 2, 2, 1, 1]);
  expect([result.measured, result.high, result.overflow]).toEqual([7, 4, 1]);
  expect(result.weekly).toEqual([
    { week: "2026-10-19", count: 1 },
    { week: "2026-10-26", count: 0 },
    { week: "2026-11-02", count: 1 },
  ]);
});

test("native delegation recursively attributes descendants once and leaves ambiguous ancestry unassigned", () => {
  const edge = (parentThreadId: string, childThreadId: string) => ({
    parentThreadId,
    childThreadId,
  });
  const result = buildDelegationAudit(
    [
      edge("root", "child"),
      edge("root", "child"),
      edge("root", "idle-child"),
      edge("child", "grandchild"),
      edge("root", "conflict"),
      edge("other-root", "conflict"),
      edge("conflict", "conflict-child"),
      edge("cycle-a", "cycle-b"),
      edge("cycle-b", "cycle-a"),
      edge("cycle-a", "cycle-child"),
    ],
    new Map([
      ["root", 30],
      ["child", 10],
      ["grandchild", 20],
      ["conflict", 99],
      ["conflict-child", 100],
      ["cycle-child", 50],
    ]),
  );
  expect(result).toEqual([
    {
      rootTokens: 30,
      descendantTokens: 30,
      directChildren: 2,
      descendants: 3,
      activeDescendants: 2,
      totalTokens: 60,
    },
  ]);
});

test("observed headroom groups home, limit, exact window length, and reset time", () => {
  const sample = (
    id: string,
    usedPercent: number,
    options: Partial<Extract<AuditFact, { kind: "headroom" }>> = {},
  ): Extract<AuditFact, { kind: "headroom" }> => ({
    ...identity(id),
    kind: "headroom",
    homeId: "home-1",
    homeLabel: "Codex",
    limitId: "codex",
    windowMinutes: 600,
    resetsAt: 1_800_000_000,
    usedPercent,
    ...options,
  });
  const rows = buildHeadroomAudit([
    sample("earlier", 42),
    sample("later", 71, { observedAt: new Date(end + 1_000).toISOString() }),
    sample("other-size", 81, { windowMinutes: 300 }),
    sample("other-reset", 99, { resetsAt: 1_800_000_100 }),
    sample("other-limit", 102, { limitId: "weekly" }),
    sample("other-home", 8, { homeId: "home-2" }),
  ]);
  expect(rows).toHaveLength(5);
  expect(rows.find((row) => row.samples === 2)).toMatchObject({
    scope: "Codex 1",
    windowMinutes: 600,
    peakUsedPercent: 71,
    headroomPercent: 29,
    peakAt: new Date(end + 1_000).toISOString(),
  });
  expect(rows.find((row) => row.peakUsedPercent === 102)?.headroomPercent).toBe(0);
});

test("concentration rounds up the top decile and heatmap matches the report time zone at DST and midnight", () => {
  const events = [
    event("heavy", 100, "2026-10-25T00:30:00Z"),
    event("heavy", 10, "2026-10-25T01:30:00Z"),
    event("next", 10, "2026-10-25T23:10:00Z", "2026-10-26"),
    ...Array.from({ length: 10 }, (_, index) => event(`one-${index}`, 1, "2026-10-25T01:30:00Z")),
  ];
  const result = buildActivityAudit(events, "Europe/Paris");
  expect(result).toMatchObject({ threadCount: 12, topCount: 2, topTokens: 120, totalTokens: 130 });
  expect(result.hourTokens[6 * 24 + 2]).toBe(120);
  expect(result.hourTokens[0]).toBe(10);
});

test("embedded browser and static export render identical filtered SVGs from the available date range", () => {
  const saturday = event("raw-thread-id", 15, "2026-10-24T11:00:00Z", "2026-10-24");
  const sunday = event("raw-thread-id", 27, "2026-10-25T01:30:00Z");
  const compaction = { ...identity("raw-compaction-id"), kind: "compaction" } as const;
  const input: LocalAuditReportInput = {
    timezone: "Europe/Paris",
    local: { events: [saturday, sunday], auditFacts: [compaction, compaction] },
  };
  const browser = new Function(
    `${auditReportRuntimeSource()}\nreturn renderLocalAuditSections;`,
  )() as typeof renderLocalAuditSections;
  const date = "2026-10-25";
  const result = browser(input, date, date, EDM115_THEME, ["context", "activity"]);
  const exports = renderLocalAuditExports(input, date, date, EDM115_THEME);
  expect(exports.map(({ name }) => name)).toEqual(["local-compactions", "local-activity-heatmap"]);
  expect(result.context).toContain(exports[0].svg);
  expect(result.context).toContain("1 recorded");
  expect(result.activity).toContain(exports[1].svg);
  expect(result.activity).toContain("Sun 02:00 · 27 local tokens");
  expect(result.activity).not.toContain("raw-thread-id");
  expect(result.context).not.toContain("raw-compaction-id");
});

test("local activity keeps local date boundaries, blank hours and weekly running totals distinct", () => {
  const from = "2026-10-25";
  const to = "2026-11-09";
  const timezone = "Europe/Paris";
  const events = [
    event("before", 500, "2026-10-24T21:59:59Z", "2026-10-24"),
    event("first", 17, "2026-10-25T01:30:00Z", from),
    event("next", 31, "2026-10-25T23:10:00Z", "2026-10-26"),
    { date: to, threadId: "last", hourOfWeek: 2, breakdown: { totalTokens: 9 } },
    event("last", 0, "2026-11-08T23:00:00Z", to),
    event("untimed", 3, "missing timestamp", to),
    event("after", 700, "2026-11-09T23:00:00Z", "2026-11-10"),
  ];
  const input: LocalAuditReportInput = { timezone, local: { events } };
  const daily = buildLocalActivityHeatmap(events, timezone, from, to, "daily");
  expect(daily.rows.map(({ label }) => label)).toEqual([
    "Mon",
    "Tue",
    "Wed",
    "Thu",
    "Fri",
    "Sat",
    "Sun",
  ]);
  expect(daily.rows.map(({ hours }) => hours.slice(0, 3))).toEqual([
    [31, null, 9],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, null],
    [null, null, 17],
  ]);
  const expected: Array<
    [mode: "weekly" | "cumulative", firstHours: (number | null)[][], tip: string]
  > = [
    [
      "weekly",
      [
        [null, null, 17],
        [31, null, null],
        [null, null, null],
        [0, null, 9],
      ],
      "Week of 2026-11-09 00:00 · 0 local tokens",
    ],
    [
      "cumulative",
      [
        [null, null, 17],
        [31, null, 17],
        [31, null, 17],
        [31, null, 26],
      ],
      "Through week of 2026-11-09 02:00 · 26 cumulative local tokens",
    ],
  ];
  const browser = new Function(
    `${auditReportRuntimeSource()}\nreturn { renderLocalAuditSections, renderLocalActivityHeatmapSvg };`,
  )() as {
    renderLocalAuditSections: typeof renderLocalAuditSections;
    renderLocalActivityHeatmapSvg: typeof renderLocalActivityHeatmapSvg;
  };
  for (const [mode, firstHours, tip] of expected) {
    const heatmap = buildLocalActivityHeatmap(events, timezone, from, to, mode);
    expect(heatmap.rows.map(({ label }) => label)).toEqual([
      "2026-10-19",
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
    ]);
    expect(heatmap.rows.map(({ hours }) => hours.slice(0, 3))).toEqual(firstHours);
    expect(heatmap.rows.every(({ hours }) => hours.length === 24)).toBe(true);
    const interactive = browser.renderLocalAuditSections(
      input,
      from,
      to,
      EDM115_THEME,
      ["activity"],
      {
        heatmap: (data, timeZone) =>
          browser.renderLocalActivityHeatmapSvg(data, timeZone, EDM115_THEME, true),
      },
      mode,
    ).activity;
    const [download] = renderLocalAuditExports(input, from, to, EDM115_THEME, ["activity"], mode);
    expect(download.name).toBe(`local-activity-heatmap-${mode}`);
    expect(download.svg).toContain('id="observation-local-activity-heatmap"');
    expect(interactive).toContain(`data-tip="${tip}"`);
    expect(download.svg).toContain(`<title>${tip}</title>`);
    expect(interactive).toContain("57 of 60 recorded local tokens had usable timing");
    expect(download.svg).toContain("57 of 60 recorded local tokens had usable timing");
    expect(interactive).toContain("31 / 60");
  }
  const weekly = renderLocalAuditExports(input, from, to, EDM115_THEME, ["activity"], "weekly")[0]
    .svg;
  expect(weekly).toContain("Week of 2026-11-02 00:00 · No timed records");
  const zeroOnly = {
    ...input,
    local: { events: events.filter(({ breakdown }) => breakdown.totalTokens === 0) },
  };
  expect(
    renderLocalAuditExports(zeroOnly, to, to, EDM115_THEME, ["activity"], "weekly")[0].svg,
  ).toContain("Week of 2026-11-09 00:00 · 0 local tokens");
});

test("interactive audit charts expose filtered values, both delegation views, and matching standalone exports", () => {
  const date = "2026-10-25";
  const families = Array.from({ length: 11 }, (_, index) => ({
    parentThreadId: `raw-root-${index}`,
    childThreadId: `raw-child-${index}`,
  }));
  const facts: AuditFact[] = [
    { ...identity("context"), kind: "context", inputTokens: 85, windowTokens: 100 },
    {
      ...identity("outside"),
      date: "2026-10-26",
      kind: "context",
      inputTokens: 120,
      windowTokens: 100,
    },
    {
      ...identity("headroom-1"),
      kind: "headroom",
      homeId: "raw-home-1",
      homeLabel: "Codex",
      limitId: "codex",
      windowMinutes: 300,
      resetsAt: 1_800_000_000,
      usedPercent: 70,
    },
    {
      ...identity("headroom-2"),
      kind: "headroom",
      homeId: "raw-home-2",
      homeLabel: "Codex",
      limitId: "codex",
      windowMinutes: 10_080,
      resetsAt: 1_800_000_000,
      usedPercent: 70,
    },
  ];
  const events = families.flatMap(({ parentThreadId, childThreadId }, index) => [
    event(parentThreadId, 20 - index, "2026-10-25T01:30:00Z"),
    event(childThreadId, 10, "2026-10-25T01:30:00Z"),
  ]);
  const input: LocalAuditReportInput = {
    timezone: "Europe/Paris",
    local: { auditFacts: facts, delegationEdges: families, events },
  };
  const browser = new Function(
    `${auditReportRuntimeSource()}\nreturn { renderLocalAuditSections, auditRangeData, buildTurnAudit, buildToolAudit, buildActivityAudit, auditTimingCell };`,
  )() as {
    renderLocalAuditSections: typeof renderLocalAuditSections;
    auditRangeData: typeof auditRangeData;
  };
  const embedded = new Map<string, () => string>();
  const sections = ["context", "delegation", "headroom"] as const;
  const result = browser.renderLocalAuditSections(input, date, date, EDM115_THEME, sections, {
    downloadMenu: (target: string) => `<button data-download="${target}"></button>`,
    registerExport: (target: string, render: () => string) => embedded.set(target, render),
  });
  expect(result.context).toContain("1 of 1 measured requests (100%)");
  expect(result.context).toContain("0 of 1 measured requests (0%)");
  expect(result.delegation).toContain("Top 10 of 11 active root chats");
  expect(result.delegation).toContain('data-audit-delegation-panel="fan-out" hidden');
  const external = browser.renderLocalAuditSections(
    input,
    date,
    date,
    EDM115_THEME,
    ["delegation"],
    { externalDelegationSelector: true },
  ).delegation;
  expect(external).not.toContain("data-audit-delegation-view");
  expect(external).toContain('data-audit-delegation-panel="fan-out" hidden');
  expect(result.delegation).toContain("11 of 11 active root chats (100%)");
  expect(result.delegation).toContain("Descendant tokens: 10");
  expect(result.headroom).toContain("30% headroom · 70% peak used");
  expect(result.headroom).toContain("Codex 1 · codex · 300 min");
  expect(result.headroom).toContain("Codex 2 · codex · 10,080 min");
  expect(result.headroom).toMatch(/Peak observed Oct 25, 2026(?:,| at) 02:00:05 GMT\+2/);
  expect(result.headroom).toContain(
    "Each dot shows the allowance left at the highest usage recorded",
  );
  expect(result.headroom?.match(/data-tip="([^"]+)"/)?.[1]).toMatch(/Codex 1.*&#10;&#10;Codex 2/);
  const interactive = Object.values(result).join("");
  expect(interactive).not.toMatch(/<table|raw-root|raw-child|raw-home/);
  expect(interactive).toContain("data-local-audit-chart");
  expect(interactive).not.toContain('width="100%" height="100%"');
  expect(browser.auditRangeData(input, date, date).facts).toHaveLength(3);
  const exports = renderLocalAuditExports(input, date, date, EDM115_THEME, sections);
  expect(exports.map(({ name }) => name)).toEqual([
    "local-context-pressure",
    "local-delegation-tokens",
    "local-delegation-fan-out",
    "local-headroom",
  ]);
  for (const { name, svg } of exports) {
    expect(embedded.get(`observation-${name}`)?.()).toBe(svg);
    expect(interactive).toContain(`data-download="observation-${name}"`);
  }
});
