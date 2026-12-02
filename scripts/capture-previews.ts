import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Locator, type Page } from "playwright-core";

import { loadPricing } from "../src/pricing";
import { renderReportHtml } from "../src/report-html";
import { loadUsageDatasets } from "../src/usage-json";

const ROOT = resolve(import.meta.dir, "..");
const VIEWPORT = { width: 1280, height: 1080 };
const DEVICE_SCALE = 1.5;
const PADDING = 12;
const BREAKDOWN_PAGE_HEIGHT = 760;

const HELP = `Usage: bun run demo:previews [options]

  --out <path>          Screenshot and gallery directory (default: docs/preview)
  --theme <name>       Report theme (default: EDM115)
  --range <preset>     7d, 30d, 90d or all (default: all)
  --from YYYY-MM-DD    Custom start date, use with --to in place of --range
  --to YYYY-MM-DD      Custom end date, use with --from in place of --range
  --mode <mode>        daily, weekly or cumulative (default: daily)
  --chart <style>      auto, bar or area (default: auto)
  --exact-counts      Show exact counts (default: off)
  --help              Show this help

Set DEMO_CHROME_PATH if Chrome is outside its usual location.`;

type Clip = { x: number; y: number; width: number; height: number };
type Preview = { title: string; file: string };
type PreviewGroup = { title: string; previews: Preview[] };
type Choice = { id: string; value: string; label: string };

const HOVER_TARGETS: Readonly<Record<string, string>> = {
  "daily-intensity-daily": "#heatmap [data-tip]",
  "daily-intensity-local": "#audit-activity [data-tip]",
  "usage-trend": "#chart [data-tip]",
  "token-speed": "#observation-assistant-message-speed [data-tip]",
  "api-platform-cache-hit-rate": "#platformObservations [data-tip]",
  "api-platform-model-tokens": "#platformObservations [data-tip]",
  "api-platform-web-searches": "#platformObservations [data-tip]",
  "api-platform-cost-usd": "#platformObservations [data-tip]",
  "api-platform-coverage": "#platformObservations [data-tip]",
  "tool-activity-local": "#localToolActivity [data-tip]",
  "delegation-tokens": "#audit-delegation [data-tip]",
  "plan-usage-history-headroom": "#audit-headroom [data-tip]",
  "plan-usage-history-context": "#audit-context [data-tip]",
  "plan-usage-history-credits": "#creditObservations [data-tip]",
  "usage-breakdown": "#analyticsBreakdown .model-group .subrow[data-tip]",
};

function parseOptions() {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: join(ROOT, "docs", "preview") },
      theme: { type: "string", default: "EDM115" },
      range: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      mode: { type: "string", default: "daily" },
      chart: { type: "string", default: "auto" },
      "exact-counts": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return null;

  const { from, to } = values;
  if (
    (from === undefined) !== (to === undefined) ||
    (from !== undefined && values.range !== undefined)
  ) {
    throw new Error("Use --from and --to together or choose a --range preset.");
  }
  for (const date of [from, to]) {
    if (date === undefined) continue;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(+parsed) ||
      parsed.toISOString().slice(0, 10) !== date
    ) {
      throw new Error(`Invalid date: ${date}. Use YYYY-MM-DD.`);
    }
  }
  if (from && to && from > to) throw new Error("--from must be on or before --to.");
  return { ...values, range: values.range ?? "all", out: resolve(values.out) };
}

type Options = NonNullable<ReturnType<typeof parseOptions>>;

function reportReady(page: Page) {
  return page.waitForFunction(
    () =>
      document.getElementById("report")?.getAttribute("aria-busy") === "false" &&
      !document.querySelector("[data-report-loading], [data-chart-loading]"),
  );
}

async function selectOption(control: Locator, value: string, flag: string) {
  const choices = await control
    .locator("option:not([hidden]):not([disabled])")
    .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
  if (!choices.includes(value)) throw new Error(`${flag} must be one of: ${choices.join(", ")}.`);
  await control.selectOption(value);
}

async function configureReport(page: Page, options: Options) {
  if ((await page.locator("#themePickerLabel").innerText()) !== options.theme) {
    await page.locator("#themePickerButton").click();
    await page.locator("#themeSearch").fill(options.theme);
    const choice = page
      .locator("#themeOptions")
      .getByRole("option", { name: options.theme, exact: true });
    if (!(await choice.count()))
      throw new Error(`Theme is unavailable in the demo report: ${options.theme}`);
    await choice.click();
  }

  await selectOption(page.locator("#mode"), options.mode, "--mode");
  await selectOption(page.locator("#chartStyle"), options.chart, "--chart");
  if (options.from && options.to) {
    await page.evaluate(
      ({ from, to }) => {
        const start = document.querySelector<HTMLInputElement>("#fromPicker")!;
        const end = document.querySelector<HTMLInputElement>("#toPicker")!;
        const dates = [
          [start, from],
          [end, to],
        ] as const;
        for (const [input, date] of from > end.value ? [...dates].reverse() : dates) {
          input.value = date;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      },
      { from: options.from, to: options.to },
    );
    if (
      (await page.locator("#fromPicker").inputValue()) !== options.from ||
      (await page.locator("#toPicker").inputValue()) !== options.to
    ) {
      throw new Error("The report did not accept the requested date range.");
    }
  } else {
    await selectOption(page.locator("#rangePreset"), options.range, "--range");
  }
  await page.locator("#rawCounts").setChecked(options["exact-counts"]);
  await reportReady(page);
  await page.evaluate(() => document.fonts.ready);
}

async function captureAreas(items: Locator, breakdown = false): Promise<Clip[]> {
  return items.evaluateAll(
    (elements, { breakdown, pageHeight }) => {
      const first = elements[0].getBoundingClientRect();
      const last = elements.at(-1)!.getBoundingClientRect();
      const left = Math.min(first.left, last.left);
      const width = Math.max(first.right, last.right) - left;
      const clip = (top: number, bottom: number) => ({
        x: left,
        y: top + scrollY,
        width,
        height: bottom - top,
      });
      if (!breakdown || last.bottom - first.top <= pageHeight)
        return [clip(first.top, last.bottom)];

      const panel = elements[0].querySelector("#analyticsBreakdown > .model-panel");
      const rows = [...(panel?.children ?? [])].flatMap((element) =>
        element.classList.contains("overall-sections") ? [...element.children] : [element],
      );
      const areas: Clip[] = [];
      let top = first.top;
      let previousBottom = top;
      for (const row of rows) {
        const bounds = row.getBoundingClientRect();
        if (bounds.bottom - top > pageHeight && previousBottom > top) {
          const boundary = (previousBottom + bounds.top) / 2;
          areas.push(clip(top, boundary));
          top = boundary;
        }
        previousBottom = bounds.bottom;
      }
      return [...areas, clip(top, last.bottom)];
    },
    { breakdown, pageHeight: BREAKDOWN_PAGE_HEIGHT },
  );
}

async function showPopover(page: Page, area: Clip, selector: string) {
  const points = await page.evaluate(
    ({ area, selector }) => {
      const top = area.y - scrollY;
      const targetX = area.x + area.width * 0.62;
      const targetY = top + Math.min(area.height * 0.35, 185);
      return [...document.querySelectorAll(selector)]
        .flatMap((element) => {
          const bounds = element.getBoundingClientRect();
          const x = Math.min(bounds.right - 1, Math.max(bounds.left + 1, targetX));
          const y = bounds.top + bounds.height / 2;
          const hit = document.elementFromPoint(x, y);
          return bounds.width &&
            bounds.height &&
            y > top + 8 &&
            y < top + area.height - 8 &&
            element.contains(hit)
            ? [{ x, y, score: Math.abs(x - targetX) + Math.abs(y - targetY) }]
            : [];
        })
        .sort((a, b) => a.score - b.score)
        .slice(0, 4);
    },
    { area, selector },
  );

  // Use real pointer events, then keep the report's tooltip within the screenshot crop
  for (const { x, y } of points) {
    await page.mouse.move(x, y);
    if (!(await page.locator("#tooltip").isVisible())) continue;
    const fits = await page.locator("#tooltip").evaluate((tooltip, { x, y, width, height }) => {
      const bounds = tooltip.getBoundingClientRect();
      if (bounds.width > width - 16 || bounds.height > height - 16) return false;
      const top = y - scrollY;
      tooltip.style.left = `${Math.max(x + 8, Math.min(bounds.left, x + width - bounds.width - 8))}px`;
      tooltip.style.top = `${Math.max(top + 8, Math.min(bounds.top, top + height - bounds.height - 8))}px`;
      return true;
    }, area);
    if (fits) return;
    await page.mouse.move(1, 1);
  }
}

async function prepareCapture(page: Page, area: Clip, hover?: string) {
  await page.mouse.move(1, 1);
  await page.evaluate((top) => {
    (document.activeElement as HTMLElement | null)?.blur();
    scrollTo(0, Math.max(0, top - 24));
  }, area.y);
  if (hover) await showPopover(page, area, hover);
}

async function captureSection(page: Page, section: Locator, path: string, hover?: string) {
  const [area] = await captureAreas(section);
  await prepareCapture(page, area, area.height <= VIEWPORT.height - 48 ? hover : undefined);
  const png = await section.screenshot({ path, animations: "disabled", scale: "device" });
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  // Chromium rounds the clip edges before applying the device scale
  if (
    Math.abs(width / DEVICE_SCALE - area.width) > 2 ||
    Math.abs(height / DEVICE_SCALE - area.height) > 2
  ) {
    throw new Error(
      `Screenshot ${width}×${height} differs from the ${area.width}×${area.height} CSS-pixel section: ${path}`,
    );
  }
}

async function captureCrop(
  page: Page,
  area: Clip,
  path: string,
  hover?: string,
  padTop = true,
  padBottom = true,
) {
  await prepareCapture(page, area, hover);
  const x = Math.max(0, Math.floor(area.x - PADDING));
  const y = Math.max(0, Math.floor(area.y - (padTop ? PADDING : 0)));
  const right = Math.min(VIEWPORT.width, Math.ceil(area.x + area.width + PADDING));
  const bottom = Math.ceil(area.y + area.height + (padBottom ? PADDING : 0));
  await page.screenshot({
    path,
    fullPage: true,
    clip: { x, y, width: right - x, height: bottom - y },
    animations: "disabled",
    scale: "device",
  });
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

async function captureCard(
  page: Page,
  card: Locator,
  group: PreviewGroup,
  out: string,
  choices: Choice[] = [],
) {
  const controls = await card.locator("select:visible").evaluateAll((selects) =>
    selects.map((element) => {
      const select = element as HTMLSelectElement;
      return {
        id: select.id,
        options: [...select.options]
          .filter((option) => !option.disabled && !option.hidden)
          .map(({ label, value }) => ({ label, value })),
      };
    }),
  );
  const next = controls.find(({ id }) => !choices.some((choice) => choice.id === id));
  if (next) {
    if (!next.id) throw new Error(`A view selector in ${group.title} needs an ID.`);
    for (const option of next.options) {
      await card.locator(`[id=${JSON.stringify(next.id)}]`).selectOption(option.value);
      await reportReady(page);
      await captureCard(page, card, group, out, [...choices, { id: next.id, ...option }]);
    }
    if (next.options.length) return;
  }

  const stem = [
    slug(group.title),
    ...choices.map(({ id, value }) => {
      if (id === "platformSource") return `source-${Number(value) + 1}`;
      return slug(id === "platformView" ? value.replace(/^platform-/, "") : value);
    }),
  ].join("-");
  const title = choices.length ? choices.map(({ label }) => label).join(" · ") : group.title;
  const file = `${stem}.png`;
  const hoverTarget = HOVER_TARGETS[stem.replace(/-source-\d+(?=-)/, "")];
  const breakdown = group.title === "Usage breakdown";
  await captureSection(page, card, join(out, file), breakdown ? undefined : hoverTarget);
  group.previews.push({ title: breakdown ? `${title} (full card)` : title, file });

  if (!breakdown) return;
  const areas = await captureAreas(card, true);
  if (areas.length < 2) return;
  for (const [index, area] of areas.entries()) {
    const part = `${stem}-part-${String(index + 1).padStart(2, "0")}.png`;
    await captureCrop(
      page,
      area,
      join(out, part),
      index === 0 ? hoverTarget : undefined,
      index === 0,
      index === areas.length - 1,
    );
    group.previews.push({ title: `${title} (part ${index + 1} of ${areas.length})`, file: part });
  }
}

function gallery(groups: PreviewGroup[], options: Options) {
  const dates = options.from
    ? `${options.from} to ${options.to}`
    : options.range === "all"
      ? "All time"
      : options.range;
  return [
    "# Report previews",
    "",
    `Synthetic demo data · ${options.theme} · ${dates} · ${options.mode} · ${options.chart} chart · exact counts ${options["exact-counts"] ? "on" : "off"}.`,
    "",
    ...groups.flatMap(({ title, previews }) => [
      `## ${title}`,
      "",
      ...previews.map(({ title, file }) => `![${title}](${file})`),
      "",
    ]),
  ].join("\n");
}

async function main() {
  const options = parseOptions();
  if (!options) return console.log(HELP);

  const [dataset] = loadUsageDatasets([join(ROOT, "demo.json")]);
  const { catalog } = await loadPricing({
    source: "bundled",
    effectiveDate: dataset.generatedAt.slice(0, 10),
  });
  const browser = await chromium.launch(
    process.env.DEMO_CHROME_PATH
      ? { executablePath: process.env.DEMO_CHROME_PATH, headless: true }
      : { channel: "chrome", headless: true },
  );
  try {
    const page = await browser.newPage({
      viewport: VIEWPORT,
      deviceScaleFactor: DEVICE_SCALE,
      locale: "en-US",
      timezoneId: dataset.timezone,
      offline: true,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.setContent(renderReportHtml(dataset, undefined, undefined, catalog));
    await reportReady(page);
    await configureReport(page, options);
    await mkdir(options.out, { recursive: true });

    const [overview] = await captureAreas(page.locator("#report > :is(header, .stats)"));
    await captureCrop(page, overview, join(options.out, "overview.png"));
    const groups: PreviewGroup[] = [
      {
        title: "Overview",
        previews: [{ title: "Title, controls and summary stats", file: "overview.png" }],
      },
    ];
    for (const card of await page.locator("#report > .section:visible").all()) {
      const headings = await card.locator("h2").allTextContents();
      const title = headings[0] ?? "Data sources and diagnostics";
      const group: PreviewGroup = { title, previews: [] };
      await captureCard(page, card, group, options.out);
      groups.push(group);
      console.log(`${title}: ${group.previews.length}`);
    }
    if (errors.length) throw new Error(`Report render failed: ${errors.join(" | ")}`);
    await writeFile(join(options.out, "README.md"), gallery(groups, options), "utf8");
    console.log(
      `Captured ${groups.reduce((count, group) => count + group.previews.length, 0)} previews in ${options.out}`,
    );
  } finally {
    await browser.close();
  }
}

await main();
