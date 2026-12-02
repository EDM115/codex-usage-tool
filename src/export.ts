import type { ProgressSink } from "./progress";
import type { ModelCatalog } from "./model-catalog";
import type { UsageDataset, WhamAnalytics } from "./types";

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { topChatTitle } from "./analytics-extended";
import { renderCapabilitiesPieSvg, renderChartSvg, renderHeatmapSvg, renderRoiSvg } from "./render";
import { renderExtendedChartSvgs } from "./render-extended";
import { renderReportHtml } from "./report-html";
import { buildCombinedPlatformUsage } from "./platform-combined";
import { platformSnapshots, platformSourceArtifactName } from "./platform-data";
import { REPORT_SECTIONS, type ReportSection } from "./sections";
import { ensureDir } from "./util";

export type ExportResult = {
  files: string[];
  warnings: string[];
};

type SvgOutput = {
  path: string;
  svg: string;
};

export async function writeOutputs(
  dataset: UsageDataset,
  outDir: string,
  options: {
    includePng: boolean;
    reportOnly?: boolean;
    sections?: ReportSection[];
    pricingCatalog?: ModelCatalog;
    progress?: ProgressSink;
  },
): Promise<ExportResult> {
  ensureDir(outDir);
  const includeChats = options.sections?.includes("chats") ?? true;
  const threadDates = new Map(
    dataset.local.threads.map((thread) => [thread.threadId, thread.updatedAt]),
  );
  const prepareAnalytics = (analytics: WhamAnalytics): WhamAnalytics => ({
    ...analytics,
    accounts: analytics.accounts?.map(prepareAnalytics),
    topChats:
      includeChats && analytics.topChats
        ? {
            ...analytics.topChats,
            chats: analytics.topChats.chats.map((chat) => ({
              ...chat,
              title: topChatTitle(chat.title),
              updatedAt: chat.updatedAt ?? threadDates.get(chat.threadId) ?? undefined,
            })),
          }
        : undefined,
    tasks: options.sections && !options.sections.includes("cloud") ? undefined : analytics.tasks,
  });
  const reportDataset: UsageDataset = {
    ...dataset,
    local: {
      ...dataset.local,
      threads: includeChats
        ? dataset.local.threads.map((thread) => ({ ...thread, title: topChatTitle(thread.title) }))
        : [],
    },
    analytics: dataset.analytics ? prepareAnalytics(dataset.analytics) : undefined,
  };
  const files: string[] = [];
  const warnings: string[] = [];
  const combined = reportDataset.platform ? buildCombinedPlatformUsage(reportDataset) : undefined;

  const dataPath = join(outDir, "usage-data.json");
  writeFileSync(dataPath, JSON.stringify(reportDataset, null, 2), "utf8");
  files.push(dataPath);
  options.progress?.step("Generated JSON data");

  const htmlPath = join(outDir, "usage-report.html");
  writeFileSync(
    htmlPath,
    renderReportHtml(
      { ...reportDataset, local: { ...reportDataset.local, threads: [] } },
      options.sections,
      combined,
      options.pricingCatalog,
    ),
    "utf8",
  );
  files.push(htmlPath);
  options.progress?.step("Generated HTML report");

  const csvPath = join(outDir, "cost-estimate.csv");
  writeFileSync(csvPath, costCsv(dataset), "utf8");
  files.push(csvPath);
  const platformCostSources = platformSnapshots(reportDataset);
  for (const [index, source] of platformCostSources.entries()) {
    if (!source.costs.length) continue;
    const platformCsvPath = join(outDir, platformSourceArtifactName("platform-costs.csv", index));
    const rows = [
      ["date", "amount", "currency"],
      ...source.costs.map(({ date, amount, currency }) => [date, String(amount), currency]),
    ];
    writeFileSync(platformCsvPath, csvRows(rows), "utf8");
    files.push(platformCsvPath);
  }
  options.progress?.step(
    platformCostSources.some((source) => source.costs.length)
      ? "Generated CSV estimate and Platform costs"
      : "Generated CSV estimate",
  );

  const svgOutputs: SvgOutput[] = [];

  if (!options.reportOnly) {
    const sections = options.sections ?? REPORT_SECTIONS;
    const enabled = new Set(sections);
    const chartDays = combined?.daily ?? dataset.daily;
    const extendedCharts = renderExtendedChartSvgs(reportDataset, sections, options.pricingCatalog);
    const plannedSvg =
      (enabled.has("intensity") ? 3 : 0) +
      (enabled.has("trend") ? 6 : 0) +
      Number(enabled.has("roi")) +
      Number(enabled.has("skills")) +
      extendedCharts.length;
    options.progress?.status(`Generating ${plannedSvg} SVG`);
    const writeChart = (name: string, svg: string) => {
      const path = join(outDir, `${name}.svg`);
      writeFileSync(path, svg, "utf8");
      files.push(path);
      svgOutputs.push({ path, svg });
      options.progress?.statusProgress(
        `Generating SVG ${svgOutputs.length}/${plannedSvg}`,
        svgOutputs.length,
        plannedSvg,
      );
    };

    for (const mode of ["daily", "weekly", "cumulative"] as const) {
      if (enabled.has("intensity"))
        writeChart(`heatmap-${mode}`, renderHeatmapSvg(dataset, mode, chartDays));
      if (enabled.has("trend")) {
        for (const style of ["bar", "area"] as const)
          writeChart(`${style}-${mode}`, renderChartSvg(dataset, mode, style, chartDays));
      }
    }
    if (enabled.has("roi")) writeChart("roi", renderRoiSvg(dataset));
    if (enabled.has("skills")) writeChart("skills-plugins-pie", renderCapabilitiesPieSvg(dataset));
    for (const chart of extendedCharts) writeChart(chart.name, chart.svg);

    options.progress?.statusDone(`Generated ${svgOutputs.length} SVG`);

    if (options.includePng) {
      options.progress?.status(`Generating ${svgOutputs.length} PNG`);

      for (const [index, output] of svgOutputs.entries()) {
        const message = `Generating PNG ${index + 1}/${svgOutputs.length}`;
        options.progress?.status(message);
        const png = await tryWritePng(output.svg, output.path.replace(/\.svg$/, ".png"));

        if (png.ok) {
          files.push(png.path);
        } else {
          warnings.push(png.warning);
        }

        options.progress?.statusProgress(message, index + 1, svgOutputs.length);
      }

      options.progress?.statusDone(
        `Generated ${svgOutputs.length} PNG`,
        warnings.length ? "failure" : "success",
      );
    }
  }

  return { files, warnings: [...new Set(warnings)] };
}

export function outputProgressWeights(options: {
  includePng: boolean;
  reportOnly?: boolean;
}): number[] {
  if (options.reportOnly) {
    return [
      1, // Write usage-data.json
      1, // Write cost CSV files
      1, // Write usage-report.html
    ];
  }

  return options.includePng
    ? [
        1, // Write usage-data.json
        1, // Write cost CSV files
        1, // Write usage-report.html
        2, // Render the batch of SVG heatmaps and charts
        4, // Rasterize every SVG to PNG, native rendering is the most expensive export step
      ]
    : [
        1, // Write usage-data.json
        1, // Write cost CSV files
        1, // Write usage-report.html
        2, // Render the batch of SVG heatmaps and charts
      ];
}

async function tryWritePng(
  svg: string,
  pngPath: string,
): Promise<{ ok: true; path: string } | { ok: false; warning: string }> {
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const renderer = new Resvg(svg, {
      fitTo: { mode: "original" },
      background: "#050811",
    });
    const png = renderer.render().asPng();
    writeFileSync(pngPath, png);

    return { ok: true, path: pngPath };
  } catch (error) {
    return {
      ok: false,
      warning: `PNG export skipped : ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function costCsv(dataset: UsageDataset): string {
  const rows = [
    [
      "date",
      "total_tokens",
      "backend_tokens",
      "local_known_tokens",
      "unattributed_tokens",
      "known_local_cost_usd",
      "estimated_unattributed_cost_usd",
      "estimated_total_cost_usd",
    ],
    ...dataset.daily.map((day) => [
      day.date,
      String(day.totalTokens),
      String(day.backendTokens ?? ""),
      String(day.localTokens.totalTokens),
      String(day.unattributedTokens),
      day.knownLocalCostUsd.toFixed(6),
      day.estimatedUnattributedCostUsd.toFixed(6),
      day.estimatedCostUsd.toFixed(6),
    ]),
  ];

  return csvRows(rows);
}

function csvRows(rows: string[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

function csvCell(value: string): string {
  if (!/[",\n]/.test(value)) {
    return value;
  }

  return `"${value.replaceAll('"', '""')}"`;
}
