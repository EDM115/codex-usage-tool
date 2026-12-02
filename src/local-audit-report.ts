import type { AuditFact, DelegationEdge } from "./local-audit";
import type { UsageTrendMode } from "./report-runtime";
import type { UsageTheme } from "./types";
import { escapeHtml, formatDateOnly, isoWeekStart, parseDateOnly } from "./util";

export type LocalAuditSection =
  | "turn"
  | "tool"
  | "context"
  | "delegation"
  | "headroom"
  | "activity";

export type AuditTokenEvent = {
  /** Calendar date in the report time zone */
  date: string;
  timestamp?: string;
  hourOfWeek?: number;
  threadId: string;
  breakdown: { totalTokens: number };
};

export type LocalAuditReportInput = {
  timezone: string;
  local: {
    auditFacts?: AuditFact[];
    delegationEdges?: DelegationEdge[];
    events?: AuditTokenEvent[];
  };
};

type TurnFact = Extract<AuditFact, { kind: "turn" }>;
type ToolFact = Extract<AuditFact, { kind: "tool" }>;
type ContextFact = Extract<AuditFact, { kind: "context" }>;
type CompactionFact = Extract<AuditFact, { kind: "compaction" }>;
type HeadroomFact = Extract<AuditFact, { kind: "headroom" }>;
type Span = [start: number, end: number];
type Quantiles = { count: number; p50: number | null; p90: number | null };
export type TurnTimingSummary = {
  total: number;
  outcomes: Record<TurnFact["outcome"], number>;
  firstToken: Quantiles;
  duration: Quantiles;
};
type TurnTimingBreakdown = {
  total: TurnTimingSummary | undefined;
  byEffort: Map<string, TurnTimingSummary>;
  byServiceTier: Map<string, TurnTimingSummary>;
  byCyberProgram: Map<string, TurnTimingSummary>;
};
type SectionOutput = Partial<Record<LocalAuditSection, string>>;
type WeeklyCompaction = { week: string; count: number };
type LocalActivityHeatmapRow = { label: string; hours: (number | null)[] };
export type LocalActivityHeatmap = {
  mode: UsageTrendMode;
  title: string;
  rows: LocalActivityHeatmapRow[];
  totalTokens: number;
  timedTokens: number;
  hasTimedData: boolean;
};
type LocalAuditCharts = {
  compactions?: (weeks: WeeklyCompaction[]) => string;
  heatmap?: (heatmap: LocalActivityHeatmap, timezone: string) => string;
  externalDelegationSelector?: boolean;
  downloadMenu?: (target: string, title: string) => string;
  registerExport?: (target: string, render: () => string) => void;
};

const LOCAL_AUDIT_SECTIONS: LocalAuditSection[] = [
  "turn",
  "tool",
  "context",
  "delegation",
  "headroom",
  "activity",
];
const AUDIT_WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const AUDIT_HEATMAP_TITLES: Record<UsageTrendMode, string> = {
  daily: "Local activity by weekday and hour",
  weekly: "Local activity by week and hour",
  cumulative: "Cumulative local activity by week and hour",
};
const AUDIT_CHART_TITLES = {
  "local-context-pressure": "Input tokens as a share of the context window",
  "local-headroom": "Observed local plan headroom",
  "local-delegation-tokens": "Delegation tokens by root chat",
  "local-delegation-fan-out": "Direct children per active root chat",
};
const auditNumberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const auditCompactFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function auditNumber(value: number): string {
  return auditNumberFormat.format(value);
}

export function auditPercent(value: number | null): string {
  if (value === null) return "—";
  if (value > 0 && value < 0.01) return "<0.01%";
  return `${auditNumber(value)}%`;
}

export function auditMs(value: number | null): string {
  if (value === null) return "—";
  return value < 1_000 ? `${auditNumber(value)} ms` : `${auditNumber(value / 1_000)} s`;
}

function auditInRange(date: string, from: string, to: string): boolean {
  return (!from || date >= from) && (!to || date <= to);
}

function auditRecordedNumber(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function auditQuantiles(values: number[]): Quantiles {
  const sorted = values.sort((a, b) => a - b);
  const percentile = (fraction: number) => {
    if (!sorted.length) return null;
    const position = fraction * (sorted.length - 1);
    const lower = Math.floor(position);
    return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
  };
  return { count: sorted.length, p50: percentile(0.5), p90: percentile(0.9) };
}

function auditTurnTimingSummary(facts: TurnFact[]): TurnTimingSummary {
  const outcomes = { completed: 0, failed: 0, interrupted: 0 };
  const firstToken: number[] = [];
  const duration: number[] = [];
  for (const fact of facts) {
    outcomes[fact.outcome]++;
    if (auditRecordedNumber(fact.timeToFirstTokenMs)) firstToken.push(fact.timeToFirstTokenMs);
    if (auditRecordedNumber(fact.durationMs)) duration.push(fact.durationMs);
  }
  return {
    total: facts.length,
    outcomes,
    firstToken: auditQuantiles(firstToken),
    duration: auditQuantiles(duration),
  };
}

function auditTurnGroups<T>(
  facts: TurnFact[],
  keyForTurn: (fact: TurnFact) => string,
  summarize: (group: TurnFact[]) => T,
): Map<string, T> {
  const groups = new Map<string, TurnFact[]>();
  for (const fact of facts) {
    const key = keyForTurn(fact);
    const group = groups.get(key);
    if (group) group.push(fact);
    else groups.set(key, [fact]);
  }
  return new Map([...groups].map(([key, group]) => [key, summarize(group)]));
}

export function turnTimingServiceTier(value?: string): string {
  const tier = value?.toLowerCase() || "unknown";
  if (tier === "standard") return "default";
  if (tier === "fast") return "priority";
  return tier;
}

function auditTurnBreakdown(facts: TurnFact[]): TurnTimingBreakdown {
  return {
    total: facts.length ? auditTurnTimingSummary(facts) : undefined,
    byEffort: auditTurnGroups(
      facts,
      ({ effort }) => effort?.toLowerCase() || "unknown",
      auditTurnTimingSummary,
    ),
    byServiceTier: auditTurnGroups(
      facts,
      ({ serviceTier }) => turnTimingServiceTier(serviceTier),
      auditTurnTimingSummary,
    ),
    byCyberProgram: auditTurnGroups(
      facts,
      ({ cyberAccessProgram }) => cyberAccessProgram ?? "unknown",
      auditTurnTimingSummary,
    ),
  };
}

export function buildTurnTimingIndex(facts: TurnFact[]) {
  return {
    overall: auditTurnBreakdown(facts),
    byModel: auditTurnGroups(
      facts,
      ({ model }) => model?.toLowerCase() || "unknown",
      auditTurnBreakdown,
    ),
  };
}

export function buildTurnAudit(facts: TurnFact[]) {
  const groups = auditTurnGroups(
    facts,
    ({ model, effort }) => JSON.stringify([model || "Unknown", effort || "Unknown"]),
    auditTurnTimingSummary,
  );
  return [...groups]
    .map(([key, summary]) => {
      const [model, effort] = JSON.parse(key) as [string, string];
      return { model, effort, ...summary };
    })
    .sort(
      (a, b) =>
        b.total - a.total || a.model.localeCompare(b.model) || a.effort.localeCompare(b.effort),
    );
}

function auditToolSpan(fact: ToolFact): Span | null {
  const { startedAtMs, completedAtMs } = fact;
  return auditRecordedNumber(startedAtMs) &&
    auditRecordedNumber(completedAtMs) &&
    completedAtMs >= startedAtMs
    ? [startedAtMs, completedAtMs]
    : null;
}

function auditTurnKey(fact: TurnFact | ToolFact): string {
  return JSON.stringify([fact.threadId, fact.turnId]);
}

function auditSpanUnion(spans: Span[]): number {
  spans.sort(([a], [b]) => a - b);
  let total = 0;
  let previousEnd = -Infinity;
  for (const [start, end] of spans) {
    total += Math.max(0, end - Math.max(start, previousEnd));
    previousEnd = Math.max(end, previousEnd);
  }
  return total;
}

export function buildToolAudit(tools: ToolFact[], turns: TurnFact[], allTools: ToolFact[] = tools) {
  const groups = new Map<
    string,
    { tool: string; outcomes: Record<ToolFact["outcome"], number>; duration: number[] }
  >();
  for (const fact of tools) {
    const group = groups.get(fact.tool) ?? {
      tool: fact.tool,
      outcomes: { success: 0, failure: 0, unknown: 0 },
      duration: [],
    };
    group.outcomes[fact.outcome]++;
    const span = auditToolSpan(fact);
    if (span) group.duration.push(span[1] - span[0]);
    groups.set(fact.tool, group);
  }
  const callsByTurn = new Map<string, ToolFact[]>();
  for (const fact of allTools) {
    const key = auditTurnKey(fact);
    const calls = callsByTurn.get(key) ?? [];
    calls.push(fact);
    callsByTurn.set(key, calls);
  }
  let busyMs = 0;
  let wallMs = 0;
  let measuredTurns = 0;
  let toolTurns = 0;
  for (const turn of turns) {
    const calls = callsByTurn.get(auditTurnKey(turn));
    if (!calls?.length) continue;
    toolTurns++;
    const end = Date.parse(turn.observedAt);
    if (!turn.durationMs || !auditRecordedNumber(turn.durationMs) || !Number.isFinite(end))
      continue;
    const start = end - turn.durationMs;
    const spans: Span[] = [];
    for (const call of calls) {
      const span = auditToolSpan(call);
      if (!span) continue;
      const overlapStart = Math.max(span[0], start);
      const overlapEnd = Math.min(span[1], end);
      if (overlapStart < overlapEnd || (overlapStart === overlapEnd && span[0] === span[1]))
        spans.push([overlapStart, overlapEnd]);
    }
    if (!spans.length) continue;
    busyMs += auditSpanUnion(spans);
    wallMs += turn.durationMs;
    measuredTurns++;
  }
  return {
    busyMs,
    wallMs,
    measuredTurns,
    toolTurns,
    busyShare: wallMs > 0 ? (100 * busyMs) / wallMs : null,
    rows: [...groups.values()]
      .map(({ tool, outcomes, duration }) => {
        const known = outcomes.success + outcomes.failure;
        return {
          tool,
          outcomes,
          known,
          total: known + outcomes.unknown,
          failureRate: known ? (100 * outcomes.failure) / known : null,
          duration: auditQuantiles(duration),
        };
      })
      .sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool)),
  };
}

export function buildContextAudit(contexts: ContextFact[], compactions: CompactionFact[]) {
  const bins: Array<{ label: string; count: number }> = [
    { label: "Below 50%", count: 0 },
    { label: "50% to below 80%", count: 0 },
    { label: "80% to below 100%", count: 0 },
    { label: "100%", count: 0 },
    { label: "Above 100%", count: 0 },
  ];
  let measured = 0;
  for (const { inputTokens, windowTokens } of contexts) {
    if (!auditRecordedNumber(inputTokens) || !windowTokens || !auditRecordedNumber(windowTokens))
      continue;
    const share = inputTokens / windowTokens;
    const bin = share < 0.5 ? 0 : share < 0.8 ? 1 : share < 1 ? 2 : share === 1 ? 3 : 4;
    bins[bin].count++;
    measured++;
  }
  const compactionsByWeek = new Map<string, number>();
  for (const { date } of compactions) {
    const week = isoWeekStart(date);
    compactionsByWeek.set(week, (compactionsByWeek.get(week) ?? 0) + 1);
  }
  const weeks = [...compactionsByWeek.keys()].sort();
  const weekly: WeeklyCompaction[] = [];
  if (weeks.length) {
    const first = parseDateOnly(weeks[0]);
    const last = parseDateOnly(weeks.at(-1)!);
    for (const date = first; date <= last; date.setUTCDate(date.getUTCDate() + 7)) {
      const week = formatDateOnly(date);
      weekly.push({ week, count: compactionsByWeek.get(week) ?? 0 });
    }
  }
  const high = bins[2].count + bins[3].count + bins[4].count;
  return { bins, measured, high, overflow: bins[4].count, compactions: compactions.length, weekly };
}

function auditThreadTokens(events: AuditTokenEvent[]): Map<string, number> {
  const threads = new Map<string, number>();
  for (const event of events) {
    const tokens = event.breakdown.totalTokens;
    if (event.threadId && auditRecordedNumber(tokens) && tokens > 0)
      threads.set(event.threadId, (threads.get(event.threadId) ?? 0) + tokens);
  }
  return threads;
}

export function buildDelegationAudit(edges: DelegationEdge[], threadTokens: Map<string, number>) {
  const parents = new Map<string, string | null>();
  const nodes = new Set<string>();
  for (const { parentThreadId, childThreadId } of edges) {
    if (!parentThreadId || !childThreadId || parentThreadId === childThreadId) continue;
    const known = parents.get(childThreadId);
    parents.set(
      childThreadId,
      known === undefined || known === parentThreadId ? parentThreadId : null,
    );
    nodes.add(parentThreadId);
    nodes.add(childThreadId);
  }
  const roots = new Map<string, string | null>();
  function rootFor(threadId: string): string | null {
    let node = threadId;
    const path = new Set<string>();
    while (!roots.has(node) && !path.has(node) && typeof parents.get(node) === "string") {
      path.add(node);
      node = parents.get(node)!;
    }
    const knownRoot = roots.get(node);
    let root = knownRoot === undefined ? node : knownRoot;
    if (path.has(node) || parents.get(node) === null) root = null;
    for (const member of path) roots.set(member, root);
    return root;
  }
  const families = new Map<
    string,
    {
      rootTokens: number | null;
      descendantTokens: number;
      directChildren: number;
      descendants: number;
      activeDescendants: number;
    }
  >();
  for (const node of nodes) {
    const root = rootFor(node);
    if (root === null || root === node) continue;
    const family = families.get(root) ?? {
      rootTokens: threadTokens.get(root) ?? null,
      descendantTokens: 0,
      directChildren: 0,
      descendants: 0,
      activeDescendants: 0,
    };
    family.descendants++;
    if (parents.get(node) === root) family.directChildren++;
    const tokens = threadTokens.get(node);
    if (tokens !== undefined) {
      family.descendantTokens += tokens;
      family.activeDescendants++;
    }
    families.set(root, family);
  }
  return [...families.values()]
    .map((family) => ({
      ...family,
      totalTokens: (family.rootTokens ?? 0) + family.descendantTokens,
    }))
    .filter((family) => family.totalTokens > 0)
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

export function buildHeadroomAudit(facts: HeadroomFact[]) {
  const groups = new Map<
    string,
    {
      homeLabel: string;
      homeScope: number;
      limitId?: string;
      windowMinutes: number;
      resetsAt: number;
      peakUsedPercent: number;
      peakAt: string;
      samples: number;
    }
  >();
  const homes = new Map<string, number>();
  const labels = new Map<string, Set<string>>();
  for (const fact of facts) {
    if (
      !auditRecordedNumber(fact.usedPercent) ||
      fact.windowMinutes <= 0 ||
      !Number.isFinite(fact.windowMinutes) ||
      !Number.isFinite(new Date(fact.resetsAt * 1_000).valueOf())
    )
      continue;
    const scope = homes.get(fact.homeId) ?? homes.size + 1;
    homes.set(fact.homeId, scope);
    const homeLabel =
      fact.homeLabel && !/[\\/]/.test(fact.homeLabel) ? fact.homeLabel : "Codex home";
    const labelHomes = labels.get(homeLabel) ?? new Set<string>();
    labelHomes.add(fact.homeId);
    labels.set(homeLabel, labelHomes);
    const key = JSON.stringify([
      fact.homeId,
      fact.limitId ?? null,
      fact.windowMinutes,
      fact.resetsAt,
    ]);
    const group = groups.get(key) ?? {
      homeLabel,
      homeScope: scope,
      limitId: fact.limitId,
      windowMinutes: fact.windowMinutes,
      resetsAt: fact.resetsAt,
      peakUsedPercent: fact.usedPercent,
      peakAt: fact.observedAt,
      samples: 0,
    };
    group.samples++;
    if (
      fact.usedPercent > group.peakUsedPercent ||
      (fact.usedPercent === group.peakUsedPercent &&
        Date.parse(fact.observedAt) > Date.parse(group.peakAt))
    ) {
      group.peakUsedPercent = fact.usedPercent;
      group.peakAt = fact.observedAt;
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      scope:
        (labels.get(group.homeLabel)?.size ?? 0) > 1
          ? `${group.homeLabel} ${group.homeScope}`
          : group.homeLabel,
      homeScope: group.homeScope,
      limitId: group.limitId,
      windowMinutes: group.windowMinutes,
      resetsAt: group.resetsAt,
      peakUsedPercent: group.peakUsedPercent,
      peakAt: group.peakAt,
      samples: group.samples,
      headroomPercent: Math.max(0, 100 - group.peakUsedPercent),
    }))
    .sort(
      (a, b) =>
        a.scope.localeCompare(b.scope) ||
        (a.limitId ?? "").localeCompare(b.limitId ?? "") ||
        a.windowMinutes - b.windowMinutes ||
        b.resetsAt - a.resetsAt,
    );
}

export function buildHeadroomSeries(rows: ReturnType<typeof buildHeadroomAudit>) {
  const series = new Map<string, { label: string; rows: typeof rows }>();
  for (const row of rows) {
    const key = JSON.stringify([row.homeScope, row.limitId ?? null, row.windowMinutes]);
    const label = `${row.scope} · ${row.limitId ?? "Unknown limit"} · ${auditNumber(row.windowMinutes)} min`;
    const group = series.get(key) ?? { label, rows: [] };
    group.rows.push(row);
    series.set(key, group);
  }
  return [...series.values()].map((group) => ({
    ...group,
    rows: group.rows.sort((a, b) => a.resetsAt - b.resetsAt),
  }));
}

export function auditHourOfWeek(
  timestamp: string,
  formatter: Intl.DateTimeFormat,
): number | undefined {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) return undefined;
  const parts = formatter.formatToParts(time);
  const day = AUDIT_WEEKDAYS.indexOf(parts.find((part) => part.type === "weekday")?.value ?? "");
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  return day >= 0 && Number.isInteger(hour) && hour >= 0 && hour < 24 ? day * 24 + hour : undefined;
}

export function auditHourFormatter(timezone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  });
}

function buildActivityConcentration(threadTokens: Map<string, number>) {
  const sorted = [...threadTokens.values()].sort((a, b) => b - a);
  const topCount = Math.ceil(sorted.length / 10);
  const topTokens = sorted.slice(0, topCount).reduce((sum, tokens) => sum + tokens, 0);
  const totalTokens = sorted.reduce((sum, tokens) => sum + tokens, 0);
  return {
    threadCount: sorted.length,
    topCount,
    topTokens,
    totalTokens,
    share: totalTokens > 0 ? (100 * topTokens) / totalTokens : null,
  };
}

function auditActivityRow(label: string): LocalActivityHeatmapRow {
  return { label, hours: Array.from({ length: 24 }, () => null) };
}

function auditActivityWeeks(
  events: AuditTokenEvent[],
  from: string,
  to: string,
): LocalActivityHeatmapRow[] {
  let first = from;
  let last = to;
  if (!from || !to) {
    for (const { date } of events) {
      if (!date || !auditInRange(date, from, to)) continue;
      if (!from && (!first || date < first)) first = date;
      if (!to && (!last || date > last)) last = date;
    }
  }
  if (!first || !last || first > last) return [];
  const rows: LocalActivityHeatmapRow[] = [];
  const end = parseDateOnly(isoWeekStart(last));
  for (
    const week = parseDateOnly(isoWeekStart(first));
    week <= end;
    week.setUTCDate(week.getUTCDate() + 7)
  ) {
    rows.push(auditActivityRow(formatDateOnly(week)));
  }
  return rows;
}

export function buildLocalActivityHeatmap(
  events: AuditTokenEvent[],
  timezone: string,
  from = "",
  to = "",
  mode: UsageTrendMode = "daily",
): LocalActivityHeatmap {
  const daily = mode === "daily";
  const rows = daily ? AUDIT_WEEKDAYS.map(auditActivityRow) : auditActivityWeeks(events, from, to);
  const byWeek = new Map(rows.map((row) => [row.label, row]));
  const byDate = new Map<string, LocalActivityHeatmapRow>();
  const formatter = auditHourFormatter(timezone);
  let totalTokens = 0;
  let timedTokens = 0;
  let hasTimedData = false;
  for (const event of events) {
    if (!event.threadId || !auditInRange(event.date, from, to)) continue;
    const tokens = event.breakdown.totalTokens;
    if (!auditRecordedNumber(tokens)) continue;
    totalTokens += tokens;
    const bucket =
      event.hourOfWeek ??
      (event.timestamp !== undefined ? auditHourOfWeek(event.timestamp, formatter) : undefined);
    if (bucket === undefined || !Number.isInteger(bucket) || bucket < 0 || bucket >= 168) continue;
    let row = daily ? rows[Math.floor(bucket / 24)] : byDate.get(event.date);
    if (!daily && !row && event.date) {
      row = byWeek.get(isoWeekStart(event.date));
      if (row) byDate.set(event.date, row);
    }
    if (!row) continue;
    const hour = bucket % 24;
    row.hours[hour] = (row.hours[hour] ?? 0) + tokens;
    timedTokens += tokens;
    hasTimedData = true;
  }
  if (mode === "cumulative") {
    for (let index = 1; index < rows.length; index++) {
      const previous = rows[index - 1].hours;
      rows[index].hours = rows[index].hours.map((tokens, hour) =>
        tokens === null ? previous[hour] : tokens + (previous[hour] ?? 0),
      );
    }
  }
  return { mode, title: AUDIT_HEATMAP_TITLES[mode], rows, totalTokens, timedTokens, hasTimedData };
}

export function buildActivityAudit(
  events: AuditTokenEvent[],
  timezone: string,
  threadTokens = auditThreadTokens(events),
) {
  const { rows } = buildLocalActivityHeatmap(events, timezone);
  return {
    ...buildActivityConcentration(threadTokens),
    hourTokens: rows.flatMap(({ hours }) => hours.map((tokens) => tokens ?? 0)),
  };
}

export function renderLocalCompactionsSvg(weeks: WeeklyCompaction[], theme: UsageTheme): string {
  const { colors } = theme;
  const width = 900,
    height = 246,
    left = 64,
    right = 858,
    top = 60,
    bottom = 202;
  const max = weeks.reduce((bound, point) => Math.max(bound, point.count), 1);
  const tickStep = Math.ceil(max / 4);
  const axisMax = Math.ceil(max / tickStep) * tickStep;
  const step = (right - left) / Math.max(1, weeks.length);
  const barWidth = Math.min(42, step * 0.72);
  const grid = Array.from({ length: axisMax / tickStep + 1 }, (_, index) => {
    const count = index * tickStep;
    const y = bottom - (count / axisMax) * (bottom - top);
    return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" stroke="${colors.line}"/><text x="${left - 10}" y="${y + 4}" text-anchor="end">${auditNumber(count)}</text>`;
  }).join("");
  const marks = weeks
    .map(({ week, count }, index) => {
      const x = left + (index + 0.5) * step;
      const barHeight = (count / axisMax) * (bottom - top);
      const label =
        index === 0 ||
        index === weeks.length - 1 ||
        (index % Math.ceil(weeks.length / 7) === 0 && (weeks.length - index - 1) * step >= 74);
      return `<rect x="${x - barWidth / 2}" y="${bottom - Math.max(barHeight, 2)}" width="${barWidth}" height="${Math.max(barHeight, 2)}" rx="1" fill="${count > 0 ? colors.accent : colors.line}"><title>Week of ${escapeHtml(week)}, ${auditNumber(count)} recorded</title></rect>${label ? `<text x="${x}" y="${bottom + 22}" text-anchor="middle">${escapeHtml(week)}</text>` : ""}`;
    })
    .join("");
  const count = weeks.reduce((total, point) => total + point.count, 0);
  return `<svg id="observation-local-compactions" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img"><title>Weekly context compactions</title><desc>${auditNumber(count)} recorded compactions grouped by Monday-start weeks in the report time zone</desc><rect width="100%" height="100%" rx="8" fill="${colors.bg}"/><g fill="${colors.muted}" font-family="${escapeHtml(theme.fonts.ui)}" font-size="11"><text x="${left}" y="28" fill="${colors.text}" font-size="16" font-weight="700">Weekly context compactions</text><text x="${left}" y="48">${auditNumber(count)} recorded · weeks start Monday</text>${grid}${marks}</g></svg>`;
}

export function renderLocalActivityHeatmapSvg(
  heatmap: LocalActivityHeatmap,
  timezone: string,
  theme: UsageTheme,
  interactive = false,
): string {
  const { colors } = theme;
  const { mode, title, rows, timedTokens, totalTokens } = heatmap;
  const width = 900,
    left = 98,
    top = interactive ? 23 : 64,
    cellWidth = 32,
    cellHeight = 24;
  const height = top + rows.length * cellHeight + 33;
  const palette = [colors.panel2, ...colors.cells.slice(1)];
  if (palette.length === 1) palette.push(colors.accent);
  const max = rows.reduce(
    (bound, row) => Math.max(bound, ...row.hours.map((tokens) => tokens ?? 0)),
    0,
  );
  const missing = "url(#local-activity-no-timing)";
  const missingPattern = `<defs><pattern id="local-activity-no-timing" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="${colors.panel2}"/><path d="M-1 1L1-1M0 6L6 0M5 7L7 5" fill="none" stroke="${colors.muted}" stroke-opacity=".35"/></pattern></defs>`;
  const cells = rows
    .map(({ label, hours }, rowIndex) => {
      const period =
        mode === "daily"
          ? label
          : mode === "weekly"
            ? `Week of ${label}`
            : `Through week of ${label}`;
      return hours
        .map((tokens, hour) => {
          const hourLabel = `${String(hour).padStart(2, "0")}:00`;
          const count =
            tokens === null
              ? "No timed records"
              : `${auditNumber(tokens)} ${mode === "cumulative" ? "cumulative " : ""}local tokens`;
          const fill =
            tokens === null
              ? missing
              : tokens > 0
                ? palette[Math.ceil(Math.sqrt(tokens / max) * (palette.length - 1))]
                : palette[0];
          const tip = escapeHtml(`${period} ${hourLabel} · ${count}`);
          return `<rect x="${left + hour * cellWidth}" y="${top + rowIndex * cellHeight}" width="${cellWidth - 3}" height="${cellHeight - 3}" rx="2" fill="${fill}" data-cell="${rowIndex * 24 + hour}"${interactive ? ` class="hit audit-heatmap-hit" data-tip="${tip}"` : ""}>${interactive ? "" : `<title>${tip}</title>`}</rect>`;
        })
        .join("");
    })
    .join("");
  const labels = rows
    .map(
      ({ label }, index) =>
        `<text x="${left - 10}" y="${top + index * cellHeight + 14}" text-anchor="end">${escapeHtml(label)}</text>`,
    )
    .join("");
  const hours = Array.from(
    { length: 12 },
    (_, index) =>
      `<text x="${left + index * 2 * cellWidth + (cellWidth - 3) / 2}" y="${top - 9}" text-anchor="middle">${String(index * 2).padStart(2, "0")}</text>`,
  ).join("");
  const scale = max > 0 ? palette : palette.slice(0, 1);
  const scaleX = 695;
  const legend = scale
    .map(
      (color, index) =>
        `<rect x="${scaleX + index * 12}" y="${height - 22}" width="10" height="10" rx="1" fill="${color}"/>`,
    )
    .join("");
  const lastTick =
    max > 0
      ? `<text x="${scaleX + scale.length * 12 + 4}" y="${height - 13}">${escapeHtml(auditCompactFormat.format(max))}</text>`
      : "";
  const coverage =
    timedTokens < totalTokens
      ? `${auditNumber(timedTokens)} of ${auditNumber(totalTokens)} recorded local tokens had usable timing`
      : `${auditNumber(timedTokens)} timed local tokens`;
  const grouping =
    mode === "daily"
      ? "Weekday rows combine matching weekdays in the selected dates"
      : mode === "weekly"
        ? "Weeks start Monday and include activity within the selected dates"
        : "Each hour shows the running total through its Monday-start week within the selected dates";
  const background = interactive
    ? ""
    : `<rect width="100%" height="100%" rx="8" fill="${colors.bg}"/>`;
  const heading = interactive
    ? ""
    : `<text x="${left}" y="28" fill="${colors.text}" font-size="16" font-weight="700">${title}</text>`;
  const accessibility = interactive
    ? `role="group" tabindex="0" aria-label="${title}" aria-describedby="chartKeyboardHint"`
    : 'role="img"';
  return `<svg id="observation-local-activity-heatmap" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${accessibility}><title>${title}</title><desc>${escapeHtml(`${coverage} in ${timezone}. ${grouping}.`)}</desc>${missingPattern}${background}<g fill="${colors.muted}" font-family="${escapeHtml(theme.fonts.ui)}" font-size="11">${heading}<text x="${left}" y="${height - 13}">${escapeHtml(timezone)} · ${escapeHtml(coverage)}</text>${hours}${labels}${cells}<rect x="551" y="${height - 22}" width="10" height="10" rx="1" fill="${missing}"/><text x="567" y="${height - 13}">No timed records</text><text x="${scaleX - 8}" y="${height - 13}" text-anchor="end">0</text>${legend}${lastTick}</g></svg>`;
}

type AuditChartName = keyof typeof AUDIT_CHART_TITLES;
type AuditHorizontalBar = {
  label: string;
  value: string;
  tip: string;
  spans: Array<{ value: number; color: string }>;
};

function auditChartSvg(
  name: AuditChartName,
  description: string,
  plot: string,
  plotHeight: number,
  theme: UsageTheme,
  interactive: boolean,
  details?: string,
): string {
  const width = 900;
  const headingHeight = interactive ? 0 : 56;
  const height = plotHeight + headingHeight;
  const title = AUDIT_CHART_TITLES[name];
  const { colors } = theme;
  const background = interactive
    ? ""
    : `<rect width="100%" height="100%" rx="8" fill="${colors.bg}"/>`;
  const heading = interactive
    ? ""
    : `<text x="24" y="26" fill="${colors.text}" font-size="16" font-weight="700">${title}</text><text x="24" y="45">${escapeHtml(description)}</text>`;
  const descriptionId = details ? `observation-${name}-description` : undefined;
  const accessibility = interactive
    ? `role="group" tabindex="0" aria-label="${title}" aria-describedby="${descriptionId ? `${descriptionId} ` : ""}chartKeyboardHint" data-local-audit-chart`
    : 'role="img"';
  return `<svg id="observation-${name}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${accessibility}><title>${title}</title><desc${descriptionId ? ` id="${descriptionId}"` : ""}>${escapeHtml(details ? `${description}. ${details}` : description)}</desc>${background}<g fill="${colors.muted}" font-family="${escapeHtml(theme.fonts.ui)}" font-size="12">${heading}<g transform="translate(0 ${headingHeight})">${plot}</g></g></svg>`;
}

function auditChartHit(
  x: number,
  y: number,
  width: number,
  height: number,
  tip: string,
  interactive: boolean,
): string {
  const hit = escapeHtml(tip);
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="transparent"${interactive ? ` class="hit" data-tip="${hit.replace(/\n/g, "&#10;")}"` : ""}>${interactive ? "" : `<title>${hit}</title>`}</rect>`;
}

function auditHorizontalBars(
  rows: AuditHorizontalBar[],
  axisMax: number,
  ticks: number[],
  format: (value: number) => string,
  theme: UsageTheme,
  interactive: boolean,
) {
  const left = 183,
    right = 744,
    top = 10,
    step = 25;
  const bottom = top + rows.length * step;
  const x = (value: number) => left + (value / axisMax) * (right - left);
  const grid = ticks
    .map(
      (value) =>
        `<line x1="${x(value)}" x2="${x(value)}" y1="${top}" y2="${bottom}" stroke="${theme.colors.line}"/><text x="${x(value)}" y="${bottom + 17}" text-anchor="middle">${format(value)}</text>`,
    )
    .join("");
  const bars = rows
    .map((row, index) => {
      const y = top + step * index + step / 2;
      let start = 0;
      const segments = row.spans
        .map(({ color, value }) => {
          const segment =
            value > 0
              ? `<rect x="${x(start)}" y="${y - 7}" width="${x(value) - left}" height="14" fill="${color}"/>`
              : "";
          start += value;
          return segment;
        })
        .join("");
      return `<text x="${left - 12}" y="${y + 4}" text-anchor="end">${escapeHtml(row.label)}</text>${segments}<text x="${right + 12}" y="${y + 4}">${escapeHtml(row.value)}</text>${auditChartHit(left, y - step / 2, right - left + 130, step, row.tip, interactive)}`;
    })
    .join("");
  return { plot: grid + bars, height: bottom + 32 };
}

export function renderLocalContextPressureSvg(
  context: ReturnType<typeof buildContextAudit>,
  theme: UsageTheme,
  interactive = false,
): string {
  const { colors } = theme;
  const palette = [colors.accent2, colors.accent2, colors.warning, colors.warning, colors.warning];
  const rows = context.bins.map(({ label, count }, index) => {
    const share = context.measured ? (100 * count) / context.measured : 0;
    return {
      label,
      value: `${auditNumber(count)} · ${auditPercent(share)}`,
      tip: `${label} of the reported context window\n${auditNumber(count)} of ${auditNumber(context.measured)} measured requests (${auditPercent(share)})`,
      spans: [{ value: share, color: palette[index] }],
    };
  });
  const { plot, height } = auditHorizontalBars(
    rows,
    100,
    [0, 25, 50, 75, 100],
    auditPercent,
    theme,
    interactive,
  );
  const description = `${auditNumber(context.measured)} measured requests · ${auditPercent(context.measured ? (100 * context.high) / context.measured : null)} used at least 80% of the reported window`;
  return auditChartSvg("local-context-pressure", description, plot, height, theme, interactive);
}

export function renderLocalDelegationTokensSvg(
  families: ReturnType<typeof buildDelegationAudit>,
  theme: UsageTheme,
  interactive = false,
): string {
  const { colors } = theme;
  const maximum = families[0]?.totalTokens ?? 1;
  const magnitude = 10 ** Math.floor(Math.log10(maximum));
  const tickStep = Math.ceil(maximum / (4 * magnitude)) * magnitude;
  const axisMax = Math.ceil(maximum / tickStep) * tickStep;
  const ticks = Array.from({ length: axisMax / tickStep + 1 }, (_, index) => index * tickStep);
  const rows = families.slice(0, 10).map((family, index) => {
    const label = `Root ${index + 1}`;
    const rootTokens = family.rootTokens === null ? "Unavailable" : auditNumber(family.rootTokens);
    const descendantShare =
      family.rootTokens === null
        ? "—"
        : auditPercent((100 * family.descendantTokens) / family.totalTokens);
    const tip = `${label} · ${auditNumber(family.totalTokens)} local tokens\nRoot tokens: ${rootTokens}\nDescendant tokens: ${auditNumber(family.descendantTokens)} · ${descendantShare} of family tokens\nDirect children: ${auditNumber(family.directChildren)}\nDescendants with tokens: ${auditNumber(family.activeDescendants)} of ${auditNumber(family.descendants)} known`;
    const spans = [
      { value: family.rootTokens ?? 0, color: colors.accent },
      { value: family.descendantTokens, color: colors.accent2 },
    ];
    return { label, value: auditCompactFormat.format(family.totalTokens), tip, spans };
  });
  const { plot, height } = auditHorizontalBars(
    rows,
    axisMax,
    ticks,
    (value) => auditCompactFormat.format(value),
    theme,
    interactive,
  );
  const legend = `<rect x="183" y="${height - 5}" width="12" height="9" fill="${colors.accent}"/><text x="201" y="${height + 3}">Root tokens</text><rect x="295" y="${height - 5}" width="12" height="9" fill="${colors.accent2}"/><text x="313" y="${height + 3}">Descendant tokens</text>`;
  const description = `Top ${auditNumber(rows.length)} of ${auditNumber(families.length)} active root chats by recorded local tokens`;
  return auditChartSvg(
    "local-delegation-tokens",
    description,
    plot + legend,
    height + 18,
    theme,
    interactive,
  );
}

export function renderLocalDelegationFanOutSvg(
  families: ReturnType<typeof buildDelegationAudit>,
  theme: UsageTheme,
  interactive = false,
): string {
  const fanOut = new Map<number, number>();
  for (const { directChildren } of families)
    fanOut.set(directChildren, (fanOut.get(directChildren) ?? 0) + 1);
  const distribution = [...fanOut].sort(([a], [b]) => a - b);
  const { colors } = theme;
  const left = 62,
    right = 862,
    top = 22,
    bottom = 170;
  const max = distribution.reduce((bound, [, roots]) => Math.max(bound, roots), 1);
  const tickStep = Math.ceil(max / 4);
  const axisMax = Math.ceil(max / tickStep) * tickStep;
  const y = (value: number) => bottom - (value / axisMax) * (bottom - top);
  const step = (right - left) / Math.max(1, distribution.length);
  const barWidth = Math.min(42, step * 0.72);
  const grid = Array.from({ length: axisMax / tickStep + 1 }, (_, index) => {
    const count = index * tickStep;
    return `<line x1="${left}" x2="${right}" y1="${y(count)}" y2="${y(count)}" stroke="${colors.line}"/><text x="${left - 10}" y="${y(count) + 4}" text-anchor="end">${auditNumber(count)}</text>`;
  }).join("");
  const marks = distribution
    .map(([children, roots], index) => {
      const x = left + (index + 0.5) * step;
      const tip = `${auditNumber(children)} direct ${children === 1 ? "child" : "children"}\n${auditNumber(roots)} of ${auditNumber(families.length)} active root chats (${auditPercent((100 * roots) / families.length)})`;
      const showLabel =
        index === 0 ||
        index === distribution.length - 1 ||
        (index % Math.ceil(distribution.length / 16) === 0 &&
          (distribution.length - index - 1) * step >= 40);
      const label = showLabel
        ? `<text x="${x}" y="${bottom + 19}" text-anchor="middle">${auditNumber(children)}</text>`
        : "";
      return `<rect x="${x - barWidth / 2}" y="${y(roots)}" width="${barWidth}" height="${bottom - y(roots)}" rx="2" fill="${colors.accent}"/>${label}${auditChartHit(x - step / 2, top, step, bottom - top, tip, interactive)}`;
    })
    .join("");
  const axes = `<text x="${left}" y="12">Active root chats</text><text x="${(left + right) / 2}" y="${bottom + 40}" text-anchor="middle">Direct children</text>`;
  return auditChartSvg(
    "local-delegation-fan-out",
    `Native parent links for ${auditNumber(families.length)} root chats with recorded family tokens`,
    axes + grid + marks,
    220,
    theme,
    interactive,
  );
}

function auditHeadroomSummary(rows: ReturnType<typeof buildHeadroomAudit>): string {
  const lowest = rows.length
    ? rows.reduce((bound, { headroomPercent }) => Math.min(bound, headroomPercent), 100)
    : null;
  return `${auditNumber(rows.length)} observed reset ${rows.length === 1 ? "window" : "windows"} · lowest remaining allowance ${auditPercent(lowest)} at recorded peaks`;
}

function auditHeadroomGuide(): string[] {
  return [
    "Each dot shows the allowance left at the highest usage recorded before that reset.",
    "Snapshots can miss peaks. Higher dots mean more allowance left. Lower dots mean closer to the limit.",
  ];
}

export function renderLocalHeadroomSvg(
  rows: ReturnType<typeof buildHeadroomAudit>,
  timezone: string,
  theme: UsageTheme,
  interactive = false,
): string {
  const { colors } = theme;
  const left = 62,
    right = 838,
    top = 23,
    bottom = 162;
  const series = buildHeadroomSeries(rows);
  const first = rows.reduce(
    (bound, { resetsAt }) => Math.min(bound, resetsAt),
    rows[0]?.resetsAt ?? 0,
  );
  const last = rows.reduce((bound, { resetsAt }) => Math.max(bound, resetsAt), first);
  const x = (reset: number) =>
    first === last
      ? (left + right) / 2
      : left + ((reset - first) / (last - first)) * (right - left);
  const y = (remaining: number) => bottom - (remaining / 100) * (bottom - top);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "shortOffset",
  });
  const shortTime = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    ...(last - first < 3 * 24 * 60 * 60
      ? ({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const)
      : {}),
  });
  const guide = [0, 25, 50, 75, 100]
    .map(
      (remaining) =>
        `<line x1="${left}" x2="${right}" y1="${y(remaining)}" y2="${y(remaining)}" stroke="${colors.line}"/><text x="${left - 10}" y="${y(remaining) + 4}" text-anchor="end">${auditPercent(remaining)}</text>`,
    )
    .join("");
  const ticks =
    first === last
      ? [first]
      : Array.from({ length: 6 }, (_, index) => first + ((last - first) * index) / 5);
  const axis = ticks
    .map(
      (reset) =>
        `<text x="${x(reset)}" y="${bottom + 20}" text-anchor="middle">${escapeHtml(shortTime.format(reset * 1_000))}</text>`,
    )
    .join("");
  const points = new Map<string, { reset: number; remaining: number; tips: string[] }>();
  const palette = colors.series.length ? colors.series : [colors.accent];
  const lines = series
    .map(({ label, rows: resets }, index) => {
      const color = palette[index % palette.length];
      const path = resets
        .map((row, i) => {
          const { resetsAt, headroomPercent, peakUsedPercent, peakAt, samples, windowMinutes } =
            row;
          const peakTime = Date.parse(peakAt);
          const key = JSON.stringify([resetsAt, headroomPercent]);
          const point = points.get(key) ?? {
            reset: resetsAt,
            remaining: headroomPercent,
            tips: [],
          };
          point.tips.push(
            `${label}\n${auditPercent(headroomPercent)} headroom · ${auditPercent(peakUsedPercent)} peak used\nResets ${time.format(resetsAt * 1_000)}\nPeak observed ${Number.isFinite(peakTime) ? time.format(peakTime) : "at an unknown time"}\n${auditNumber(samples)} recorded ${samples === 1 ? "sample" : "samples"}`,
          );
          points.set(key, point);
          const connected = i > 0 && resetsAt - resets[i - 1].resetsAt <= windowMinutes * 60;
          return `${connected ? "L" : "M"}${x(resetsAt)} ${y(headroomPercent)}`;
        })
        .join(" ");
      const dots = resets
        .map(
          ({ resetsAt, headroomPercent }) =>
            `<circle cx="${x(resetsAt)}" cy="${y(headroomPercent)}" r="3.5" fill="${color}"/>`,
        )
        .join("");
      return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2"/>${dots}`;
    })
    .join("");
  const hits = [...points.values()]
    .sort((a, b) => a.reset - b.reset || a.remaining - b.remaining)
    .map(({ reset, remaining, tips }) =>
      auditChartHit(x(reset) - 8, y(remaining) - 8, 16, 16, tips.join("\n\n"), interactive),
    )
    .join("");
  const legend = series
    .map(({ label }, index) => {
      const x = left + (index % 3) * 270;
      const y = bottom + 49 + Math.floor(index / 3) * 18;
      const legendLabel = label.length > 35 ? `${label.slice(0, 34)}…` : label;
      return `<rect x="${x}" y="${y - 9}" width="12" height="9" rx="2" fill="${palette[index % palette.length]}"/><text x="${x + 18}" y="${y}">${escapeHtml(legendLabel)}${legendLabel === label ? "" : `<title>${escapeHtml(label)}</title>`}</text>`;
    })
    .join("");
  const labels = `<text x="${left}" y="13">Allowance remaining at observed peak</text><text x="${right}" y="${bottom + 37}" text-anchor="end">Reset time · ${escapeHtml(timezone)}</text>`;
  const captionTop = bottom + 56 + Math.ceil(series.length / 3) * 18;
  const captionLines = auditHeadroomGuide();
  const caption = interactive
    ? ""
    : captionLines
        .map((line, index) => `<text x="${left}" y="${captionTop + index * 16}">${line}</text>`)
        .join("");
  return auditChartSvg(
    "local-headroom",
    auditHeadroomSummary(rows),
    labels + guide + axis + lines + hits + legend + caption,
    captionTop + (interactive ? 0 : 28),
    theme,
    interactive,
    interactive ? undefined : captionLines.join(" "),
  );
}

export function auditRangeData(dataset: LocalAuditReportInput, from: string, to: string) {
  const seen = new Set<string>();
  const allFacts = (dataset.local.auditFacts ?? []).filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return {
    allFacts,
    facts: allFacts.filter(({ date }) => auditInRange(date, from, to)),
    events: () => (dataset.local.events ?? []).filter(({ date }) => auditInRange(date, from, to)),
  };
}

function auditCopy(text: string): string {
  return `<p class="section-copy">${escapeHtml(text)}</p>`;
}

export function auditTimingCell(summary: Quantiles, total: number): string {
  return `${auditMs(summary.p50)} / ${auditMs(summary.p90)} (${auditNumber(summary.count)}/${auditNumber(total)})`;
}

function auditChartCard(
  name: AuditChartName,
  summary: string,
  render: (interactive: boolean) => string,
  charts?: LocalAuditCharts,
  guide?: string,
): string {
  if (!charts) return render(false);
  const title = AUDIT_CHART_TITLES[name];
  const target = `observation-${name}`;
  charts.registerExport?.(target, () => render(false));
  const menu = charts.downloadMenu?.(target, title) ?? "";
  return `<article class="observation-card"><div class="observation-head"><div class="section-title"><h3>${title}</h3>${auditCopy(summary)}${guide ? auditCopy(guide) : ""}</div>${menu}</div><div class="observation-chart">${render(true)}</div></article>`;
}

export function renderLocalAuditSections(
  dataset: LocalAuditReportInput,
  from: string,
  to: string,
  theme: UsageTheme,
  sections: Iterable<LocalAuditSection> = LOCAL_AUDIT_SECTIONS,
  charts?: LocalAuditCharts,
  mode: UsageTrendMode = "daily",
): SectionOutput {
  const selected = new Set(sections);
  const { facts, events } = auditRangeData(dataset, from, to);
  const result: SectionOutput = {};
  if (selected.has("context")) {
    const context = buildContextAudit(
      facts.filter((fact) => fact.kind === "context"),
      facts.filter((fact) => fact.kind === "compaction"),
    );
    let pressure = auditCopy(
      "No requests had both input tokens and a recorded context window in the selected dates",
    );
    if (context.measured) {
      const summary = `${auditPercent((100 * context.high) / context.measured)} of ${auditNumber(context.measured)} measured requests used at least 80% of their reported context window`;
      pressure = auditChartCard(
        "local-context-pressure",
        summary,
        (interactive) => renderLocalContextPressureSvg(context, theme, interactive),
        charts,
      );
    }
    result.context =
      pressure +
      (context.weekly.length
        ? (charts?.compactions?.(context.weekly) ??
          renderLocalCompactionsSvg(context.weekly, theme))
        : auditCopy("No context compactions recorded in the selected dates"));
  }
  const activityEvents = selected.has("delegation") || selected.has("activity") ? events() : [];
  const threadTokens = auditThreadTokens(activityEvents);
  if (selected.has("delegation")) {
    const families = buildDelegationAudit(dataset.local.delegationEdges ?? [], threadTokens);
    if (families.length) {
      const tokens = auditChartCard(
        "local-delegation-tokens",
        `Top ${auditNumber(Math.min(10, families.length))} of ${auditNumber(families.length)} active root chats · token totals include all observed descendant generations`,
        (interactive) => renderLocalDelegationTokensSvg(families, theme, interactive),
        charts,
      );
      const fanOut = auditChartCard(
        "local-delegation-fan-out",
        `Native parent links for ${auditNumber(families.length)} root chats with recorded family tokens`,
        (interactive) => renderLocalDelegationFanOutSvg(families, theme, interactive),
        charts,
      );
      if (charts) {
        const selector = charts.externalDelegationSelector
          ? ""
          : '<select data-audit-delegation-view aria-label="Delegation view"><option value="tokens">Tokens by root chat</option><option value="fan-out">Direct children per root chat</option></select>';
        result.delegation = `${selector}<div data-audit-delegation-panel="tokens">${tokens}</div><div data-audit-delegation-panel="fan-out" hidden>${fanOut}</div>`;
      } else result.delegation = tokens + fanOut;
    } else
      result.delegation = auditCopy(
        "No natively linked delegation family had recorded local tokens in the selected dates",
      );
  }
  if (selected.has("headroom")) {
    const headroom = buildHeadroomAudit(facts.filter((fact) => fact.kind === "headroom"));
    if (headroom.length) {
      result.headroom = auditChartCard(
        "local-headroom",
        auditHeadroomSummary(headroom),
        (interactive) => renderLocalHeadroomSvg(headroom, dataset.timezone, theme, interactive),
        charts,
        auditHeadroomGuide().join(" "),
      );
    } else
      result.headroom = auditCopy(
        "No local rate-limit snapshots with a known reset window in the selected dates",
      );
  }
  if (selected.has("activity")) {
    const activity = buildActivityConcentration(threadTokens);
    const heatmap = buildLocalActivityHeatmap(activityEvents, dataset.timezone, from, to, mode);
    const concentration =
      activity.share === null
        ? auditCopy("No local chats with recorded tokens in the selected dates")
        : auditCopy(
            `The top 10% of local chats (${auditNumber(activity.topCount)} of ${auditNumber(activity.threadCount)}, rounded up) used ${auditPercent(activity.share)} of recorded chat tokens (${auditNumber(activity.topTokens)} / ${auditNumber(activity.totalTokens)})`,
          );
    result.activity =
      concentration +
      (heatmap.hasTimedData
        ? (charts?.heatmap?.(heatmap, dataset.timezone) ??
          renderLocalActivityHeatmapSvg(heatmap, dataset.timezone, theme))
        : auditCopy("No local token records had usable timing in the selected dates"));
  }
  return result;
}

export function renderLocalAuditExports(
  dataset: LocalAuditReportInput,
  from: string,
  to: string,
  theme: UsageTheme,
  sections: Iterable<LocalAuditSection> = LOCAL_AUDIT_SECTIONS,
  mode: UsageTrendMode = "daily",
): Array<{ name: string; svg: string }> {
  const selected = new Set(sections);
  const { facts, events } = auditRangeData(dataset, from, to);
  const activityEvents = selected.has("delegation") || selected.has("activity") ? events() : [];
  const outputs: Array<{ name: string; svg: string }> = [];
  if (selected.has("context")) {
    const context = buildContextAudit(
      facts.filter((fact) => fact.kind === "context"),
      facts.filter((fact) => fact.kind === "compaction"),
    );
    if (context.measured)
      outputs.push({
        name: "local-context-pressure",
        svg: renderLocalContextPressureSvg(context, theme),
      });
    if (context.weekly.length)
      outputs.push({
        name: "local-compactions",
        svg: renderLocalCompactionsSvg(context.weekly, theme),
      });
  }
  if (selected.has("delegation")) {
    const families = buildDelegationAudit(
      dataset.local.delegationEdges ?? [],
      auditThreadTokens(activityEvents),
    );
    if (families.length)
      outputs.push(
        { name: "local-delegation-tokens", svg: renderLocalDelegationTokensSvg(families, theme) },
        { name: "local-delegation-fan-out", svg: renderLocalDelegationFanOutSvg(families, theme) },
      );
  }
  if (selected.has("headroom")) {
    const headroom = buildHeadroomAudit(facts.filter((fact) => fact.kind === "headroom"));
    if (headroom.length)
      outputs.push({
        name: "local-headroom",
        svg: renderLocalHeadroomSvg(headroom, dataset.timezone, theme),
      });
  }
  if (selected.has("activity")) {
    const heatmap = buildLocalActivityHeatmap(activityEvents, dataset.timezone, from, to, mode);
    const name = mode === "daily" ? "local-activity-heatmap" : `local-activity-heatmap-${mode}`;
    if (heatmap.hasTimedData)
      outputs.push({ name, svg: renderLocalActivityHeatmapSvg(heatmap, dataset.timezone, theme) });
  }
  return outputs;
}

export function auditReportRuntimeSource(): string {
  const functions = [
    escapeHtml,
    formatDateOnly,
    parseDateOnly,
    isoWeekStart,
    auditNumber,
    auditPercent,
    auditMs,
    auditInRange,
    auditRecordedNumber,
    auditQuantiles,
    auditTurnTimingSummary,
    auditTurnGroups,
    turnTimingServiceTier,
    auditTurnBreakdown,
    buildTurnTimingIndex,
    buildTurnAudit,
    auditToolSpan,
    auditTurnKey,
    auditSpanUnion,
    buildToolAudit,
    buildContextAudit,
    auditThreadTokens,
    buildDelegationAudit,
    buildHeadroomAudit,
    buildHeadroomSeries,
    auditHourOfWeek,
    auditHourFormatter,
    buildActivityConcentration,
    auditActivityRow,
    auditActivityWeeks,
    buildLocalActivityHeatmap,
    buildActivityAudit,
    renderLocalCompactionsSvg,
    renderLocalActivityHeatmapSvg,
    auditChartSvg,
    auditChartHit,
    auditHorizontalBars,
    renderLocalContextPressureSvg,
    renderLocalDelegationTokensSvg,
    renderLocalDelegationFanOutSvg,
    auditHeadroomSummary,
    auditHeadroomGuide,
    renderLocalHeadroomSvg,
    auditRangeData,
    auditCopy,
    auditTimingCell,
    auditChartCard,
    renderLocalAuditSections,
  ];
  const exports =
    "auditRangeData, auditTimingCell, auditMs, auditPercent, buildTurnAudit, buildTurnTimingIndex, turnTimingServiceTier, buildToolAudit, buildActivityAudit, renderLocalAuditSections, renderLocalActivityHeatmapSvg";
  return `const { ${exports} } = (() => {\nconst LOCAL_AUDIT_SECTIONS = ${JSON.stringify(LOCAL_AUDIT_SECTIONS)};\nconst AUDIT_WEEKDAYS = ${JSON.stringify(AUDIT_WEEKDAYS)};\nconst AUDIT_HEATMAP_TITLES = ${JSON.stringify(AUDIT_HEATMAP_TITLES)};\nconst AUDIT_CHART_TITLES = ${JSON.stringify(AUDIT_CHART_TITLES)};\nconst auditNumberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });\nconst auditCompactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });\n${functions.map((fn) => fn.toString()).join("\n")}\nreturn { ${exports} };\n})();`;
}
