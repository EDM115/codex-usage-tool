import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { expect, test } from "bun:test";

import { buildDataset } from "../src/aggregate";
import { emptyPaymentHistory } from "../src/payments";
import { parseArgs } from "../src/cli";
import { loadPricing } from "../src/pricing";
import { renderChartSvg, renderHeatmapSvg, renderRoiSvg } from "../src/render";
import {
  BUILTIN_CODEX_THEMES,
  EDM115_THEME,
  resolveUsageThemes,
} from "../src/theme";

test("theme resolution defaults to EDM115 without a usable config", () => {
  const result = resolveUsageThemes([]);

  expect(result.themeChoice).toBe("EDM115");
  expect(result.theme).toBe(EDM115_THEME);
  expect(result.availableThemes.slice(0, 3).map((row) => row.id)).toEqual([
    "EDM115",
    "absolutely-dark",
    "absolutely-light",
  ]);
});

test("config custom colors win over its named TUI theme", () => {
  const homePath = createConfig(`
[tui]
theme = "dracula"
[desktop.appearanceDarkChromeTheme]
accent = "#123456"
surface = "#010203"
ink = "#fefefe"
`);
  const result = resolveUsageThemes([{ path: homePath, label: "custom" }]);

  expect(result.themeChoice).toBe("config");
  expect(result.theme.colors.bg).toBe("#010203");
  expect(result.theme.colors.accent).toBe("#123456");
  expect(result.availableThemes.slice(0, 3).map((row) => row.id)).toEqual([
    "config",
    "EDM115",
    "absolutely-dark",
  ]);
});

test("config falls back to a checked-in named TUI theme", () => {
  const homePath = createConfig(`[tui]\ntheme = "dracula"\n`);
  const result = resolveUsageThemes([{ path: homePath, label: "named" }]);

  expect(result.themeChoice).toBe("config");
  expect(result.theme.colors.bg).toBe(BUILTIN_CODEX_THEMES.dracula.bg);
  expect(result.theme.source).toContain("config.toml");
});

test("an explicit CLI theme overrides config and unusable choices fail", () => {
  const homePath = createConfig(`[tui]\ntheme = "dracula"\n`);
  const { theme } = parseArgs(["generate", "--theme", "ayu-light"]);
  const result = resolveUsageThemes([{ path: homePath, label: "named" }], theme);

  expect(result.themeChoice).toBe("ayu-light");
  expect(result.theme.colors.bg).toBe(BUILTIN_CODEX_THEMES["ayu-light"].bg);
  expect(() => resolveUsageThemes([], "config")).toThrow(
    "--theme config requires a usable Codex config theme",
  );
  expect(() => parseArgs(["generate", "--theme", "missing-theme"])).toThrow("Unknown theme");
});

function createConfig(text: string): string {
  const homePath = join(tmpdir(), `codex-theme-test-${crypto.randomUUID()}`);
  mkdirSync(homePath, { recursive: true });
  writeFileSync(join(homePath, "config.toml"), text.trim());

  return homePath;
}

test("CLI keeps repeated usage inputs, Codex homes and offline payment overrides separate", () => {
  const options = parseArgs([
    "generate",
    "--usage-json",
    "laptop/usage-data.json",
    "--codex-home",
    "desktop/.codex",
    "--usage-json",
    "archive/usage-data.json",
    "--from",
    "2026-07-01",
    "--payments-json",
    "payments.json",
    "--no-api",
  ]);

  expect(options).toMatchObject({
    usageJsons: ["laptop/usage-data.json", "archive/usage-data.json"],
    codexHomes: ["desktop/.codex"],
    from: "2026-07-01",
    paymentsJson: "payments.json",
    noApi: true,
  });
  expect(() => parseArgs(["generate", "--payments-json"])).toThrow(
    "--payments-json requires a value",
  );
});

test("batch SVG renderers use the CLI-selected dataset theme", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  const resolution = resolveUsageThemes([], "dracula");
  const dataset = buildDataset({
    profileResult: { fetched: false, error: "offline" },
    events: [],
    codexHomes: [{ path: "home", label: "home" }],
    sourceMode: "local",
    from: null,
    to: null,
    timezone: "Europe/Paris",
    localStats: { rolloutFiles: 0, sqliteDatabases: 0, sqliteThreads: 0, parseErrors: [] },
    pricing,
    estimateModel: "gpt-5.6-sol",
    ...resolution,
  });
  const heatmap = renderHeatmapSvg(dataset, "daily");
  const chart = renderChartSvg(dataset, "daily", "bar");

  for (const svg of [heatmap, chart]) {
    expect(svg).toContain(resolution.theme.colors.bg);
    expect(svg).toContain(resolution.theme.colors.text);
    expect(svg).toContain(resolution.theme.colors.accent);
  }
});

test("batch heatmap and trend exports align partial weeks and retain compact axis context", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  const dates = Array.from({ length: 30 }, (_, index) =>
    new Date(Date.UTC(2026, 5, 27 + index)).toISOString().slice(0, 10),
  );
  const dataset = buildDataset({
    profileResult: { fetched: false, error: "offline" },
    events: dates.map((date, index) => ({
      eventId: `event-${index}`,
      homePath: "home",
      homeLabel: "home",
      rolloutPath: `home/${date}.jsonl`,
      threadId: `thread-${index}`,
      timestamp: `${date}T08:00:00.000Z`,
      date,
      model: "gpt-5.5",
      breakdown: {
        inputTokens: 90 + index,
        cachedInputTokens: 20,
        outputTokens: 10,
        reasoningOutputTokens: 2,
        totalTokens: 100 + index,
      },
    })),
    codexHomes: [{ path: "home", label: "home" }],
    sourceMode: "local",
    from: null,
    to: null,
    timezone: "Europe/Paris",
    localStats: {
      rolloutFiles: dates.length,
      sqliteDatabases: 0,
      sqliteThreads: 0,
      parseErrors: [],
    },
    pricing,
    estimateModel: "gpt-5.5",
    ...resolveUsageThemes([]),
  });

  const heatmap = renderHeatmapSvg(dataset, "daily");
  expect(heatmap).toContain('height="204"');
  expect(heatmap).toContain('<rect x="42" y="34"');
  expect(heatmap).toContain(">Less</text>");
  expect(heatmap).toContain(">More</text>");
  expect(heatmap).not.toContain("Profile totals are authoritative");

  const chart = renderChartSvg(dataset, "daily", "bar");
  expect(chart).toContain(">2026-07-01</text>");
  expect(chart).not.toContain(">2026-07-25</text>");
  expect(chart).toContain(">2026-07-26</text>");

  const comparison = renderChartSvg(
    {
      ...dataset,
      daily: [
        { ...dataset.daily[0], totalTokens: 1_000_000, estimatedCostUsd: 2 },
        { ...dataset.daily[1], totalTokens: 1_000_000, estimatedCostUsd: 6 },
      ],
    },
    "daily",
    "bar",
  );
  const bars = [
    ...comparison.matchAll(/<rect class="bar" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)"/g),
  ];
  const costDots = [
    ...comparison.matchAll(/<circle class="trend-cost-dot" cx="([\d.]+)" cy="([\d.]+)"/g),
  ];
  expect(bars).toHaveLength(2);
  expect(costDots).toHaveLength(2);
  expect(Number(costDots[0][1])).toBeCloseTo(Number(bars[0][1]) + Number(bars[0][3]) / 2);
  expect(bars[0][2]).toBe(bars[1][2]);
  expect(Number(costDots[0][2])).toBeGreaterThan(Number(bars[0][2]));
  expect(Number(costDots[1][2])).toBeLessThan(Number(bars[1][2]));
});

test("batch ROI export includes payment-only months and its own legend", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  const payments = emptyPaymentHistory();
  payments.complete = true;
  payments.overrides = { "2026-06": 24, "2026-07": 100 };
  payments.sources = [{ kind: "json", label: "payments.json", status: "complete" }];
  const dataset = buildDataset({
    profileResult: { fetched: false, error: "offline" },
    events: [
      {
        eventId: "event-july",
        homePath: "home",
        homeLabel: "home",
        rolloutPath: "home/2026-07-10.jsonl",
        threadId: "thread-july",
        timestamp: "2026-07-10T08:00:00.000Z",
        date: "2026-07-10",
        model: "gpt-5.5",
        breakdown: {
          inputTokens: 900_000,
          cachedInputTokens: 200_000,
          outputTokens: 100_000,
          reasoningOutputTokens: 20_000,
          totalTokens: 1_000_000,
        },
      },
    ],
    codexHomes: [{ path: "home", label: "home" }],
    sourceMode: "local",
    from: null,
    to: null,
    timezone: "Europe/Paris",
    localStats: { rolloutFiles: 1, sqliteDatabases: 0, sqliteThreads: 0, parseErrors: [] },
    pricing,
    estimateModel: "gpt-5.5",
    payments,
    ...resolveUsageThemes([]),
  });

  const roi = renderRoiSvg(dataset);
  expect(roi).toContain(">2026-06</text>");
  expect(roi).toContain(">2026-07</text>");
  expect(roi).toContain("Amount paid");
  expect(roi).toContain("Estimated API value");
  expect(roi).toContain("Conventional ROI");
});
