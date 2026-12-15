import type { UsageDataset } from "./types";
import type { ModelCatalog } from "./model-catalog";
import { LOCAL_AUDIT_REPORT_SECTIONS, type ReportSection } from "./sections";
import { renderLocalAuditExports } from "./local-audit-report";
import { buildLocalToolActivity } from "./local-tool-activity";
import { planBalanceSources, renderPlanBalanceSvg, samplePlanBalance } from "./plan-balance";
import { creditSeries, renderObservationSvg, timingSeries } from "./report-observations";
import { workspaceSurfaceName } from "./report-runtime";
import {
  platformSeries,
  renderPlatformCoverageSvg,
  summarizePlatformForReport,
} from "./report-platform";
import { platformSnapshots, platformSourceArtifactName } from "./platform-data";

type Point = { date: string; values: Record<string, number>; details?: Record<string, string> };
type Chart = { name: string; title: string; points: Point[]; unit: string };

const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

export function renderExtendedChartSvgs(
  dataset: UsageDataset,
  sections: readonly ReportSection[],
  pricingCatalog?: ModelCatalog,
): Array<{ name: string; svg: string }> {
  const enabled = new Set(sections);
  const daily = dataset.analytics?.dailyTokenUsageBreakdown?.data ?? [];
  const workspace = dataset.analytics?.workspaceUsageCounts?.data ?? [];
  const charts: Chart[] = [];
  for (const [section, name, field, title] of [
    ["feature", "feature", "threadSource", "By feature"],
    ["history-model", "models", "model", "By model"],
    ["history-surface", "surfaces", "surface", "By surface"],
    ["turn", "turn", "turnTrigger", "By turn start"],
  ] as const) {
    if (!enabled.has(section) || !daily.length) continue;
    charts.push({
      name: `usage-${name}`,
      title: `Total usage history - ${title}`,
      unit: "attributed usage",
      points: daily.map((bucket) => {
        const values: Record<string, number> = {};
        for (const row of bucket.attribution ?? []) {
          const key = categoryName(row[field]);
          values[key] = (values[key] ?? 0) + row.value;
        }
        return { date: bucket.date, values };
      }),
    });
  }
  for (const [section, name, title, source] of [
    ["tool-plugins", "plugin-activity", "Plugins called", dataset.analytics?.pluginUsage],
    ["tool-skills", "skill-activity", "Skills used", dataset.analytics?.skillUsage],
  ] as const) {
    if (!enabled.has(section) || !source?.data.length) continue;
    charts.push({
      name,
      title,
      unit: "uses",
      points: source.data.map((bucket) => ({
        date: bucket.date,
        values: Object.fromEntries(bucket.rows.map((row) => [row.label, row.count])),
      })),
    });
  }
  if (enabled.has("tools-local")) {
    const { points } = buildLocalToolActivity(
      dataset.local.auditFacts ?? [],
      dataset.dateRange.from ?? "",
      dataset.dateRange.to ?? "",
    );
    if (points.length)
      charts.push({
        name: "local-tool-activity",
        title: "Local tool calls",
        unit: "calls",
        points,
      });
  }
  for (const [section, name, title, field] of [
    ["messages-model", "messages-model", "Messages by model", "models"],
    ["messages-surface", "messages-surface", "Messages by surface", "clients"],
  ] as const) {
    if (!enabled.has(section) || !workspace.length) continue;
    charts.push({
      name,
      title,
      unit: "messages",
      points: workspace.map((bucket) => {
        const values: Record<string, number> = {};
        for (const row of bucket[field]) {
          const raw = String(
            field === "models"
              ? (row.model ?? "other")
              : (row.client_id ?? row.clientId ?? "other"),
          );
          const label =
            field === "models" ? (/^other$/i.test(raw) ? "other" : raw) : workspaceSurfaceName(raw);
          values[label] = (values[label] ?? 0) + Number(row.turns ?? 0);
        }
        values.other =
          (values.other ?? 0) +
          Math.max(
            0,
            Number(bucket.totals.turns ?? 0) -
              Object.values(values).reduce((sum, value) => sum + value, 0),
          );
        return { date: bucket.date, values };
      }),
    });
  }
  const from = dataset.dateRange.from ?? "";
  const to = dataset.dateRange.to ?? "";
  const balances = enabled.has("plan-balance") ? planBalanceSources(dataset.analytics).flatMap((source) => {
    const series = samplePlanBalance(source.history, from, to);
    return series ? [{ name: source.name, svg: renderPlanBalanceSvg(source, series, dataset.theme) }] : [];
  }) : [];
  const observations = [
    ...(enabled.has("speed")
      ? timingSeries(dataset.local.timingSamples ?? [], from, to, "daily", dataset.local.auditFacts)
      : []),
    ...(enabled.has("credits") ? creditSeries(dataset, from, to) : []),
  ];
  const platformCharts = enabled.has("platform")
    ? platformSnapshots(dataset).flatMap((source, index) => {
        const reportSource = summarizePlatformForReport(source, pricingCatalog);
        const coverage = renderPlatformCoverageSvg(reportSource, from, to, dataset.theme);
        return [
          ...platformSeries(reportSource)
            .filter((chart) => chart.points.length)
            .map((chart) => ({
              name: platformSourceArtifactName(chart.name, index),
              svg: renderObservationSvg(chart, dataset.theme),
            })),
          ...(coverage
            ? [{ name: platformSourceArtifactName("platform-coverage", index), svg: coverage }]
            : []),
        ];
      })
    : [];
  const localSections = LOCAL_AUDIT_REPORT_SECTIONS.filter(([section]) => enabled.has(section)).map(
    ([, kind]) => kind,
  );
  const localActivityModes = localSections.includes("activity")
    ? (["weekly", "cumulative"] as const)
    : [];
  return [
    ...charts.map((chart) => ({ name: chart.name, svg: renderStackedChart(dataset, chart) })),
    ...observations
      .filter((chart) => chart.points.length)
      .map((chart) => ({ name: chart.name, svg: renderObservationSvg(chart, dataset.theme) })),
    ...platformCharts,
    ...balances,
    ...renderLocalAuditExports(dataset, from, to, dataset.theme, localSections),
    ...localActivityModes.flatMap((mode) =>
      renderLocalAuditExports(dataset, from, to, dataset.theme, ["activity"], mode),
    ),
  ];
}

function renderStackedChart(dataset: UsageDataset, chart: Chart): string {
  const points = [...chart.points].sort((a, b) => a.date.localeCompare(b.date));
  const sums = new Map<string, number>();
  for (const point of points)
    for (const [key, value] of Object.entries(point.values))
      sums.set(key, (sums.get(key) ?? 0) + value);
  const categories = [...sums]
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => key);
  const width = Math.max(1100, 130 + points.length * 6);
  const legendRows = Math.ceil(categories.length / 3);
  const height = 410 + legendRows * 25;
  const left = 70;
  const right = width - 30;
  const top = 78;
  const bottom = 335;
  const plotWidth = right - left;
  const plotHeight = bottom - top;
  const maximum = Math.max(
    1,
    ...points.map((point) => Object.values(point.values).reduce((sum, value) => sum + value, 0)),
  );
  const palette = dataset.theme.colors.series;
  const color = (index: number) => palette[index % palette.length] ?? dataset.theme.colors.accent;
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((fraction) => {
      const y = bottom - fraction * plotHeight;
      return `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${escape(dataset.theme.colors.line)}"/><text x="${left - 12}" y="${y + 4}" text-anchor="end" fill="${escape(dataset.theme.colors.muted)}" font-size="12">${escape(format(maximum * fraction))}</text>`;
    })
    .join("");
  const bars = points
    .map((point, index) => {
      const step = plotWidth / Math.max(1, points.length);
      const x = left + index * step + Math.max(0.5, step * 0.1);
      const barWidth = Math.max(1, step * 0.8);
      let y = bottom;
      return categories
        .map((category, categoryIndex) => {
          const value = Math.max(0, point.values[category] ?? 0);
          if (!value) return "";
          const barHeight = (value / maximum) * plotHeight;
          y -= barHeight;
          const detail =
            point.details?.[category] ??
            `${point.date} - ${category} : ${format(value)} ${chart.unit}`;
          return `<rect x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" fill="${escape(color(categoryIndex))}"><title>${escape(detail)}</title></rect>`;
        })
        .join("");
    })
    .join("");
  const labels = points
    .filter(
      (_, index) =>
        index % Math.max(1, Math.ceil(points.length / 9)) === 0 || index === points.length - 1,
    )
    .map((point) => {
      const index = points.indexOf(point);
      const x = left + ((index + 0.5) * plotWidth) / Math.max(1, points.length);
      return `<text x="${x}" y="${bottom + 23}" text-anchor="middle" fill="${escape(dataset.theme.colors.muted)}" font-size="11">${escape(point.date)}</text>`;
    })
    .join("");
  const legend = categories
    .map((category, index) => {
      const column = index % 3;
      const row = Math.floor(index / 3);
      const x = left + column * (plotWidth / 3);
      const y = 390 + row * 25;
      return `<rect x="${x}" y="${y - 10}" width="10" height="10" fill="${escape(color(index))}"/><text x="${x + 17}" y="${y}" fill="${escape(dataset.theme.colors.text)}" font-size="12">${escape(category)} - ${escape(format(sums.get(category) ?? 0))}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(chart.title)}"><rect width="100%" height="100%" fill="${escape(dataset.theme.colors.bg)}"/><g font-family="${escape(dataset.theme.fonts.ui)}"><text x="${left}" y="35" fill="${escape(dataset.theme.colors.text)}" font-size="21" font-weight="700">${escape(chart.title)}</text><text x="${left}" y="57" fill="${escape(dataset.theme.colors.muted)}" font-size="13">${escape(`${points.length} days - ${chart.unit}`)}</text>${grid}${bars}${labels}${legend}</g></svg>`;
}

function format(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function categoryName(raw: string): string {
  return /^(gpt-|codex-)/i.test(raw)
    ? raw
    : raw.toLowerCase() === "github_code_review"
      ? "GitHub Code Review"
      : raw
          .replace(/^start[-_]/, "")
          .replace(/[_-]/g, " ")
          .replace(/\b\w/g, (match) => match.toUpperCase());
}
