import type { TimingSample, UsageDataset, UsageTheme, WhamAnalytics } from "./types";
import { codexCreditBalance } from "./observations";
import type { UsageTrendMode } from "./report-runtime";
import { escapeHtml } from "./util";

type ObservationPoint = {
  date: string;
  value: number;
  detail: string;
  interactiveDetail?: string;
  observedAt?: string;
  inferred?: boolean;
};
export type ObservationSeries = {
  name: string;
  title: string;
  unit: string;
  summary: string;
  description: string;
  mode: UsageTrendMode;
  points: ObservationPoint[];
  periodRange?: { from: string; to: string };
  billedTotal?: number;
};
type ObservationStyle = "bar" | "area";
type ObservationFormatter = (value: number, unit: string) => string;
type ObservationAuditInput = {
  kind: string;
  date: string;
  recordedItems?: number;
  measuredItems?: number;
  model?: string;
};

function displayObservation(value: number, unit = ""): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: /^[A-Z]{3}$/.test(unit) ? 6 : 2,
  }).format(value);
}

export function formatObservationMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function observationPeriod(date: string, mode: UsageTrendMode): string {
  if (mode !== "weekly") return date;
  const monday = new Date(`${date}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() + 1 - (monday.getUTCDay() || 7));
  return monday.toISOString().slice(0, 10);
}

export function timingSeries(
  samples: TimingSample[],
  from = "",
  to = "",
  mode: UsageTrendMode = "daily",
  facts: readonly ObservationAuditInput[] = [],
): ObservationSeries[] {
  const series: ObservationSeries[] = [];
  for (const [kind, name, title, description] of [
    [
      "assistant-message",
      "assistant-message-speed",
      "Assistant message speed",
      "Recorded content tokens per second for timed commentary and final messages, mostly available in newer rollouts",
    ],
    [
      "turn",
      "turn-output-rate",
      "Whole-turn output rate",
      "Reported output tokens per second across completed turns, including tool and wait time",
    ],
  ] as const) {
    const emptyPeriod = () => ({
      tokens: 0,
      ms: 0,
      count: 0,
      recorded: 0,
      measured: 0,
      models: new Map<string, { recorded: number; measured: number }>(),
    });
    const addCoverage = (
      period: ReturnType<typeof emptyPeriod>,
      model: string,
      recorded: number,
      measured: number,
    ) => {
      const totals = period.models.get(model) ?? { recorded: 0, measured: 0 };
      totals.recorded += recorded;
      totals.measured += measured;
      period.models.set(model, totals);
    };
    const periods = new Map<string, ReturnType<typeof emptyPeriod>>();
    const messageRates: number[] = [];
    const firstTokenMs: number[] = [];
    let tokens = 0,
      ms = 0,
      count = 0;
    for (const sample of samples) {
      if (sample.kind !== kind || (from && sample.date < from) || (to && sample.date > to))
        continue;
      const date = observationPeriod(sample.date, mode);
      const period = periods.get(date) ?? emptyPeriod();
      period.tokens += sample.outputTokens;
      period.ms += sample.durationMs;
      period.count += 1;
      periods.set(date, period);
      tokens += sample.outputTokens;
      ms += sample.durationMs;
      count += 1;
      if (kind === "assistant-message")
        messageRates.push((sample.outputTokens * 1_000) / sample.durationMs);
      if (sample.timeToFirstTokenMs !== undefined) firstTokenMs.push(sample.timeToFirstTokenMs);
    }
    let recorded = 0,
      measured = 0;
    if (kind === "assistant-message") {
      for (const fact of facts) {
        if (
          fact.kind !== "assistant-message-coverage" ||
          (from && fact.date < from) ||
          (to && fact.date > to)
        )
          continue;
        const { recordedItems, measuredItems } = fact;
        if (
          recordedItems === undefined ||
          !Number.isSafeInteger(recordedItems) ||
          recordedItems <= 0 ||
          measuredItems === undefined ||
          !Number.isSafeInteger(measuredItems) ||
          measuredItems < 0 ||
          measuredItems > recordedItems
        )
          continue;
        const date = observationPeriod(fact.date, mode);
        const period = periods.get(date) ?? emptyPeriod();
        period.recorded += recordedItems;
        period.measured += measuredItems;
        addCoverage(period, fact.model || "", recordedItems, measuredItems);
        periods.set(date, period);
        recorded += recordedItems;
        measured += measuredItems;
      }
    }
    if (!count && !recorded) continue;
    const median = observationMedian(firstTokenMs);
    const messageMedian = observationMedian(messageRates);
    const summary = [
      count ? `${displayObservation((tokens * 1_000) / ms)} tokens/s duration-weighted` : "",
      recorded
        ? `${displayObservation(measured)}/${displayObservation(recorded)} recorded messages timed${measured !== count ? ` in covered records · ${displayObservation(count)} chart samples` : ""}`
        : `${count} timed ${kind === "turn" ? "turn" : "message"}${count === 1 ? "" : "s"}`,
      messageMedian === undefined
        ? ""
        : `${displayObservation(messageMedian)} tokens/s p50 across timed messages`,
      median === undefined
        ? ""
        : `${displayObservation(median / 1_000)} s median to first token (${firstTokenMs.length} ${firstTokenMs.length === 1 ? "turn" : "turns"})`,
    ]
      .filter(Boolean)
      .join(" · ");
    const running = emptyPeriod();
    const points: ObservationPoint[] = [];
    const orderedPeriods = [...periods].sort(([a], [b]) => a.localeCompare(b));
    for (const [date, bucket] of orderedPeriods) {
      running.tokens += bucket.tokens;
      running.ms += bucket.ms;
      running.count += bucket.count;
      running.recorded += bucket.recorded;
      running.measured += bucket.measured;
      if (mode === "cumulative") {
        for (const [model, totals] of bucket.models)
          addCoverage(running, model, totals.recorded, totals.measured);
      }
      if (!bucket.count) continue;
      const period = mode === "cumulative" ? running : bucket;
      const coverageDetail = period.recorded
        ? ` · ${displayObservation(period.measured)}/${displayObservation(period.recorded)} recorded messages timed${period.measured !== period.count ? " in covered records" : ""}`
        : "";
      const modelCoverage = [...period.models]
        .filter(([model]) => model || period.models.size > 1)
        .sort(([first], [second]) => first.localeCompare(second))
        .map(
          ([model, totals]) =>
            `\n${model || "Model unavailable"} · ${displayObservation(totals.measured)}/${displayObservation(totals.recorded)} timed`,
        )
        .join("");
      points.push({
        date,
        value: (period.tokens * 1_000) / period.ms,
        detail: `${period.count} sample${period.count === 1 ? "" : "s"}${coverageDetail}${modelCoverage}`,
      });
    }
    const periodRange = {
      from: from ? observationPeriod(from, mode) : orderedPeriods[0][0],
      to: to ? observationPeriod(to, mode) : orderedPeriods[orderedPeriods.length - 1][0],
    };
    series.push({ name, title, unit: "tokens/s", description, mode, points, summary, periodRange });
  }
  return series;
}

function observationMedian(values: number[]): number | undefined {
  if (!values.length) return undefined;
  values.sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

function codexBalancePoints(account: WhamAnalytics, usdRate: number): ObservationPoint[] {
  const anchors = new Map<string, NonNullable<WhamAnalytics["creditBalances"]>[number]>();
  for (const reading of account.creditBalances ?? []) {
    const date = reading.observedAt.slice(0, 10);
    const previous = anchors.get(date);
    if (!previous || Date.parse(reading.observedAt) > Date.parse(previous.observedAt))
      anchors.set(date, reading);
  }
  const dates = [...anchors.keys()].sort();
  const latest = dates.at(-1);
  if (!latest) return [];

  const usage = new Map<string, Map<string, number>>();
  for (const event of account.creditUsageEvents ?? []) {
    if (event.date > latest) continue;
    const surfaces = usage.get(event.date) ?? new Map<string, number>();
    surfaces.set(
      event.productSurface,
      (surfaces.get(event.productSurface) ?? 0) + event.creditAmount,
    );
    usage.set(event.date, surfaces);
  }
  const firstUsage = [...usage.keys()].sort()[0];
  const credits = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
  const point = (date: string, value: number, anchorDate: string): ObservationPoint => {
    const observedAt = anchors.get(date)?.observedAt;
    const detail = [
      observedAt
        ? "Reported ChatGPT balance"
        : `Estimated end-of-day balance · ${date} · anchored to ${anchorDate}`,
      `${formatObservationMoney(value * usdRate)} USD estimated`,
    ];
    const surfaces = [...(usage.get(date) ?? [])].sort(([a], [b]) => a.localeCompare(b));
    if (surfaces.length) {
      detail.push(
        `Reported use that day · ${credits.format(surfaces.reduce((total, [, amount]) => total + amount, 0))} credits`,
      );
      for (const [surface, amount] of surfaces) {
        detail.push(`${surface.replaceAll("_", " ")} · ${credits.format(amount)} credits`);
      }
    }
    return { date, value, observedAt, inferred: !observedAt, detail: detail.join("\n") };
  };
  if (!firstUsage) return dates.map((date) => point(date, anchors.get(date)!.balance, date));

  const dayMs = 86_400_000;
  const oldest = Date.parse(firstUsage) - dayMs;
  const reconstructed: ObservationPoint[] = [];
  let anchorDate = latest;
  let balance = anchors.get(latest)!.balance;
  // Walk from end of day to end of the prior day, resetting at each actual reading
  for (let timestamp = Date.parse(latest); timestamp >= oldest; timestamp -= dayMs) {
    const date = new Date(timestamp).toISOString().slice(0, 10);
    const reading = anchors.get(date);
    if (reading) {
      balance = reading.balance;
      anchorDate = date;
    }
    reconstructed.push(point(date, balance, anchorDate));
    balance += [...(usage.get(date)?.values() ?? [])].reduce((total, amount) => total + amount, 0);
  }
  return dates
    .filter((date) => Date.parse(date) < oldest)
    .map((date) => point(date, anchors.get(date)!.balance, date))
    .concat(reconstructed.reverse());
}

export function creditSeries(
  dataset: UsageDataset,
  from = "",
  to = "",
  mode: UsageTrendMode = "daily",
): ObservationSeries[] {
  const analytics = dataset.analytics;
  const accounts = analytics?.accounts ?? (analytics ? [analytics] : []);
  const usdRate = dataset.creditUsdRate ?? 0.04;
  const rateBasis = dataset.creditUsdRate === undefined ? "reference" : "configured";
  const series: ObservationSeries[] = [];
  for (const [index, account] of accounts.entries()) {
    const credits = account.usage?.credits;
    const points = codexBalancePoints(account, usdRate);
    const latest = points.at(-1);
    const balance = codexCreditBalance(credits?.balance);
    if (!latest && credits?.unlimited !== true && balance === undefined) continue;
    const title = `Codex credits · ${account.accountLabel || (account.accountId ? `ChatGPT account ${index + 1}` : "Unscoped account")}`;
    const summary =
      credits?.unlimited === true
        ? "Current balance is unlimited"
        : !latest
          ? `${displayObservation(balance!)} credits reported, date unavailable · ${formatObservationMoney(balance! * usdRate)} USD estimated`
          : "";
    series.push({
      name: `codex-credit-balance-${index + 1}`,
      title,
      unit: "credits",
      summary,
      description: points.some(({ inferred }) => inferred)
        ? `Outlined points mark reported balances. Other days are estimated by adding back reported usage, so missing top-ups or adjustments can affect the estimate. USD uses a ${rateBasis} rate of ${usdRate} per credit.`
        : `Balance reported by ChatGPT for this account. USD uses a ${rateBasis} rate of ${usdRate} per credit.`,
      mode,
      points,
    });
  }
  const wallets = new Map<string, ObservationSeries>();
  for (const row of dataset.externalCreditBalances ?? []) {
    const key = JSON.stringify([row.wallet, row.label]);
    const title = `${row.wallet === "daybreak" ? "Daybreak credits" : "API Platform credits"} · ${row.label}`;
    const wallet = wallets.get(key) ?? {
      name: `${row.wallet}-credit-balance-${wallets.size + 1}`,
      title,
      unit: "USD",
      summary: "",
      description: "Imported balance readings in USD",
      mode,
      points: [],
    };
    wallet.points.push({ date: row.observedAt, value: row.balance, detail: "Imported" });
    wallets.set(key, wallet);
  }
  for (const wallet of wallets.values()) {
    wallet.points.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    series.push(wallet);
  }
  return series.map((chart) => {
    const periods = new Map<string, ObservationPoint>();
    let latestDay = "";
    for (const point of chart.points) {
      const day = point.date.slice(0, 10);
      if ((from && day < from) || (to && day > to)) continue;
      latestDay = day;
      const date = observationPeriod(day, mode);
      periods.set(date, {
        ...point,
        date,
        observedAt: point.inferred ? undefined : (point.observedAt ?? point.date),
      });
    }
    const points = [...periods.values()];
    const latest = points.at(-1);
    const estimatedUsd =
      latest && chart.unit === "credits"
        ? ` · ${formatObservationMoney(latest.value * usdRate)} USD estimated`
        : "";
    const summary = latest
      ? `${latest.inferred ? "Estimated balance" : "Latest in selected dates"} · ${displayObservation(latest.value, chart.unit)} ${chart.unit} · ${latestDay} UTC${estimatedUsd}`
      : chart.points.length
        ? ""
        : chart.summary;
    return { ...chart, summary, points };
  });
}

export function observationDates(dataset: UsageDataset): string[] {
  return [
    ...(dataset.local.timingSamples ?? []).map(({ date }) => date),
    ...(dataset.local.auditFacts ?? []).map(({ date }) => date),
    ...(dataset.platform ? dataset.platform.coverage.flatMap(({ from, to }) => [from, to]) : []),
    ...creditSeries(dataset).flatMap(({ points }) => points.map(({ date }) => date)),
  ];
}

export function renderObservationSvg(
  chart: ObservationSeries,
  theme: UsageTheme,
  style: ObservationStyle = "area",
  interactive = false,
  format: ObservationFormatter = displayObservation,
): string {
  const { colors } = theme;
  const { periodRange } = chart;
  const display = interactive && chart.billedTotal !== undefined ? formatObservationMoney : format;
  const width = 900,
    height = interactive ? 207 : 265;
  const left = 68,
    right = 858,
    top = interactive ? 14 : 72,
    bottom = height - 46;
  const min = chart.points.reduce((bound, point) => Math.min(bound, point.value), 0);
  const max = chart.points.reduce((bound, point) => Math.max(bound, point.value), 0);
  const span = max - min || 1;
  const dates = chart.points.map((point) => Date.parse(point.date));
  const start = periodRange ? Date.parse(periodRange.from) : dates[0];
  const end = periodRange ? Date.parse(periodRange.to) : (dates.at(-1) ?? start);
  const periodMs = (chart.mode === "weekly" ? 7 : 1) * 86_400_000;
  const periodWidth = periodRange ? (right - left) / (1 + (end - start) / periodMs) : 0;
  const step = dates
    .slice(1)
    .reduce((gap, date, index) => Math.min(gap, date - dates[index]), end - start);
  const barWidth = periodWidth
    ? Math.min(44, periodWidth * 0.78)
    : start === end
      ? 44
      : Math.min(44, (((right - left) * step) / (end - start + step)) * 0.78);
  const inset = style === "bar" ? barWidth / 2 + 2 : 0;
  const xFor = (timestamp: number) => {
    if (periodWidth) return left + ((timestamp - start) / periodMs + 0.5) * periodWidth;
    return start === end
      ? (left + right) / 2
      : left + inset + ((timestamp - start) / (end - start)) * (right - left - 2 * inset);
  };
  const yFor = (value: number) => bottom - ((value - min) / span) * (bottom - top);
  const zero = yFor(0);
  const points = chart.points.map((point, index) => ({
    ...point,
    timestamp: dates[index],
    x: xFor(dates[index]),
    y: yFor(point.value),
  }));
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((fraction) => {
      const y = bottom - fraction * (bottom - top);
      return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}" stroke="${colors.line}"/><text x="${left - 9}" y="${y + 4}" text-anchor="end">${escapeHtml(display(min + fraction * span, chart.unit))}</text>`;
    })
    .join("");
  let lastLabelX = -Infinity;
  const pointLabels = points.map(({ date, x }) => ({ date, x }));
  const axisLabels =
    periodRange && start !== end
      ? [
          { date: periodRange.from, x: xFor(start) },
          ...pointLabels.filter(({ date }) => date !== periodRange.from && date !== periodRange.to),
          { date: periodRange.to, x: xFor(end) },
        ]
      : pointLabels;
  const lastLabel = axisLabels.at(-1);
  const labels = axisLabels
    .map((point, index) => {
      if (
        index > 0 &&
        lastLabel &&
        point !== lastLabel &&
        (point.x - lastLabelX < 100 || lastLabel.x - point.x < 100)
      )
        return "";
      lastLabelX = point.x;
      return `<text x="${point.x}" y="${bottom + 24}" text-anchor="middle">${escapeHtml(point.date)}</text>`;
    })
    .join("");
  const details = points.map((point) => {
    const date = chart.mode === "weekly" ? `Week of ${point.date}` : point.date;
    const observation = point.observedAt ? `\nObserved : ${point.observedAt}` : "";
    const detail = interactive ? (point.interactiveDetail ?? point.detail) : point.detail;
    return escapeHtml(
      `${date}\n${display(point.value, chart.unit)} ${chart.unit}\n${detail}${observation}`,
    ).replaceAll("\n", "&#10;");
  });
  const hasInferred = points.some(({ inferred }) => inferred);
  const marks = points
    .map((point, index) => {
      const label = interactive ? "" : `<title>${details[index]}</title>`;
      const recorded = point.inferred === false && hasInferred;
      const outline = recorded ? ` stroke="${colors.text}" stroke-width="1.5"` : "";
      if (style === "bar" && point.value !== 0) {
        const anchor = recorded ? `<circle cx="${point.x}" cy="${point.y}" r="3"${outline}/>` : "";
        return `<rect x="${point.x - barWidth / 2}" y="${Math.min(point.y, zero)}" width="${barWidth}" height="${Math.abs(point.y - zero)}">${label}</rect>${anchor}`;
      }
      return `<circle cx="${point.x}" cy="${point.y}" r="${recorded || points.length <= 150 ? 3.2 : 1.6}"${outline}>${label}</circle>`;
    })
    .join("");
  const runs: (typeof points)[] = [];
  if (style === "area") {
    let run: typeof points = [];
    for (const point of points) {
      const previous = run.at(-1);
      if (periodRange && previous && point.timestamp - previous.timestamp > periodMs) {
        runs.push(run);
        run = [];
      }
      run.push(point);
    }
    runs.push(run);
  }
  const line = runs
    .filter((run) => run.length > 1)
    .map((run) => {
      const coordinates = run.map(({ x, y }) => `${x},${y}`).join(" ");
      return `<polygon points="${run[0].x},${zero} ${coordinates} ${run[run.length - 1].x},${zero}" fill="${colors.accent}" opacity=".22"/><polyline points="${coordinates}" fill="none" stroke="${colors.accent}" stroke-width="2" stroke-linejoin="round"/>`;
    })
    .join("");
  const hitRadius = Math.min(44, periodWidth) / 2;
  const hits = interactive
    ? points
        .map((point, index) => {
          const startX = hitRadius
            ? point.x - hitRadius
            : index === 0
              ? left
              : (points[index - 1].x + point.x) / 2;
          const endX = hitRadius
            ? point.x + hitRadius
            : index === points.length - 1
              ? right
              : (point.x + points[index + 1].x) / 2;
          return `<rect class="hit" x="${startX}" y="${top - 4}" width="${endX - startX}" height="${bottom - top + 8}" data-tip="${details[index]}"/>`;
        })
        .join("")
    : "";
  const exportHeader = interactive
    ? ""
    : `<text x="${left}" y="28" fill="${colors.text}" font-size="16" font-weight="700">${escapeHtml(chart.title)}</text><text x="${left}" y="51" font-size="12">${escapeHtml(chart.summary)}</text>`;
  const background = interactive ? "" : `<rect width="100%" height="100%" fill="${colors.bg}"/>`;
  const chartLabel = escapeHtml(`${chart.title}, ${chart.unit}`);
  const accessibility = interactive
    ? `role="group" tabindex="0" aria-label="${chartLabel}" aria-describedby="chartKeyboardHint"`
    : 'role="img"';
  return `<svg id="observation-${chart.name}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${accessibility}><title>${escapeHtml(chart.title)}</title><desc>${escapeHtml(chart.description)}</desc>${background}<g fill="${colors.muted}" font-family="${escapeHtml(theme.fonts.ui)}" font-size="11">${exportHeader}${grid}${line}<g fill="${colors.accent}">${marks}</g>${labels}${hits}</g></svg>`;
}

export function renderObservationCards(
  charts: ObservationSeries[],
  theme: UsageTheme,
  empty: string,
  style: ObservationStyle,
  downloadMenu: (target: string, title: string) => string,
  format: ObservationFormatter = displayObservation,
): string {
  if (!charts.length) return `<p class="section-copy">${escapeHtml(empty)}</p>`;
  return charts
    .map((chart) => {
      const target = `observation-${chart.name}`;
      const text =
        chart.billedTotal === undefined
          ? chart.summary
          : `${formatObservationMoney(chart.billedTotal)} ${chart.unit} in the selected dates`;
      const summary = text ? `<p class="section-copy">${escapeHtml(text)}</p>` : "";
      return `<article class="observation-card"><div class="observation-head"><div class="section-title"><h3>${escapeHtml(chart.title)}</h3><p class="section-copy">${escapeHtml(chart.description)}</p>${summary}</div>${chart.points.length ? downloadMenu(target, chart.title) : ""}</div>${chart.points.length ? `<div class="observation-chart">${renderObservationSvg(chart, theme, style, true, format)}</div>` : `<p class="section-copy">${escapeHtml(empty)}</p>`}</article>`;
    })
    .join("");
}

export function observationRuntimeSource(): string {
  return [
    escapeHtml,
    codexCreditBalance,
    displayObservation,
    formatObservationMoney,
    observationPeriod,
    observationMedian,
    timingSeries,
    codexBalancePoints,
    creditSeries,
    observationDates,
    renderObservationSvg,
    renderObservationCards,
  ]
    .map((fn) => fn.toString())
    .join("\n");
}
