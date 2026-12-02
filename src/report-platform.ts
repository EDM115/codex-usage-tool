import { pricingAt } from "./model-catalog";
import type { ModelCatalog } from "./model-catalog";
import {
  isPublicPlatformLabel,
  pairedMetricCoverage,
  platformMetricGroup,
  platformReportDimensions,
  platformTokenMeasures,
  sumReportedPlatformMetrics,
} from "./platform-data";
import type {
  PlatformActivityRow,
  PlatformAnalytics,
  PlatformCapability,
  PlatformDimensions,
} from "./platform-data";
import { bundledPricingCatalog, LONG_CONTEXT_THRESHOLD } from "./pricing";
import { formatObservationMoney } from "./report-observations";
import type { ObservationSeries } from "./report-observations";
import type { UsageTrendMode } from "./report-runtime";
import type { PricingTier, UsageTheme } from "./types";
import { escapeHtml } from "./util";

type PlatformReportActivity = PlatformActivityRow & { pricing?: PlatformPointContext };
type PlatformReportData = Omit<PlatformAnalytics, "activity"> & {
  activity: PlatformReportActivity[];
};
type PlatformPointContext = Record<string, number>;
type PlatformObservation = { date: string; value?: number; context?: PlatformPointContext };
type PlatformChartDefinition = {
  name: string;
  title: string;
  unit: string;
  description: string;
  capability: PlatformCapability;
  metric: string;
  group?: keyof Pick<PlatformDimensions, "model" | "serviceTier" | "apiSource">;
};
export type PlatformSeries = ObservationSeries & { view: string; viewLabel: string };
const platformNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const platformPercent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const platformEstimateOptions = { minimumFractionDigits: 2, maximumFractionDigits: 8 };
const platformEstimate = new Intl.NumberFormat("en-US", platformEstimateOptions);
const platformUnitPrices = {
  web_searches: {
    label: "Estimated web search call fees",
    basis: "standard tool rate; model tokens separate",
  },
  file_searches: {
    label: "Estimated file search call fees",
    basis: "Responses API rate; storage separate",
  },
  moderations: { label: "Moderation cost", basis: "free endpoint" },
  audio_speeches: { label: "Estimated speech cost", basis: "published character rates" },
  audio_transcriptions: {
    label: "Estimated transcription cost",
    basis: "published per-minute estimates",
  },
  code_interpreter_sessions: {
    label: "Estimated Code Interpreter cost",
    basis: "legacy 20-minute sessions at the default 1 GB tier",
  },
} as const;
type PlatformUnitPrice = keyof typeof platformUnitPrices;
const platformContextLabels: Record<string, string> = {
  input: "Input tokens",
  output: "Output tokens",
  modelRequests: "Requests",
  total: "Total tokens",
  cached: "Cached input tokens",
  cacheWrite: "Cache-write tokens",
  reasoning: "Reasoning tokens",
  images: "Images",
  characters: "Speech characters",
  seconds: "Duration (seconds)",
  num_sessions: "Sessions",
  num_containers: "Containers",
  containerRequests: "Container requests",
  num_requests: "Tool calls",
  num_model_requests: "Model requests",
};
const platformChartDefinitions: PlatformChartDefinition[] = [
  {
    name: "requests",
    title: "Model requests",
    unit: "requests",
    description: "Requests reported by the organization Completions export",
    capability: "completions",
    metric: "modelRequests",
  },
  {
    name: "tokens",
    title: "Model tokens",
    unit: "tokens",
    description: "Completions input and output tokens",
    capability: "completions",
    metric: "total",
  },
  {
    name: "input-tokens",
    title: "Input tokens",
    unit: "tokens",
    description: "Completions input tokens, including cache reads and writes",
    capability: "completions",
    metric: "input",
  },
  {
    name: "output-tokens",
    title: "Output tokens",
    unit: "tokens",
    description: "Completions output tokens across text, audio, and images",
    capability: "completions",
    metric: "output",
  },
  {
    name: "cache-hit-rate",
    title: "Input cache hit rate",
    unit: "%",
    description: "Cached reads divided by input tokens for records reporting both counts",
    capability: "completions",
    metric: "cacheRate",
  },
  {
    name: "cached-tokens",
    title: "Cached input tokens",
    unit: "tokens",
    description: "Reported Completions input tokens read from cache",
    capability: "completions",
    metric: "cached",
  },
  {
    name: "cache-write-tokens",
    title: "Cache-write tokens",
    unit: "tokens",
    description: "Reported Completions input tokens written to cache",
    capability: "completions",
    metric: "cacheWrite",
  },
  {
    name: "reasoning-tokens",
    title: "Reasoning tokens",
    unit: "tokens",
    description: "Reported reasoning tokens within Completions output",
    capability: "completions",
    metric: "reasoning",
  },
  {
    name: "model-requests",
    title: "Requests by model",
    unit: "requests",
    description: "Completions requests by reported model",
    capability: "completions",
    metric: "modelRequests",
    group: "model",
  },
  {
    name: "model-tokens",
    title: "Tokens by model",
    unit: "tokens",
    description: "Completions input and output tokens by reported model",
    capability: "completions",
    metric: "total",
    group: "model",
  },
  {
    name: "tier-requests",
    title: "Requests by service tier",
    unit: "requests",
    description: "Completions requests by reported service tier",
    capability: "completions",
    metric: "modelRequests",
    group: "serviceTier",
  },
  {
    name: "source-requests",
    title: "Requests by API source",
    unit: "requests",
    description:
      "Completions requests by reported API source. Unlabeled means source attribution is unavailable",
    capability: "completions",
    metric: "modelRequests",
    group: "apiSource",
  },
  {
    name: "decision-requests",
    title: "Decision requests",
    unit: "requests",
    description: "Requests reported by the separate Decisions export",
    capability: "decisions",
    metric: "modelRequests",
  },
  {
    name: "decision-tokens",
    title: "Decision tokens",
    unit: "tokens",
    description: "Input and output tokens reported by the separate Decisions export",
    capability: "decisions",
    metric: "total",
  },
  {
    name: "embedding-requests",
    title: "Embedding requests",
    unit: "requests",
    description: "Requests reported by the Embeddings export",
    capability: "embeddings",
    metric: "modelRequests",
  },
  {
    name: "embedding-tokens",
    title: "Embedding input tokens",
    unit: "tokens",
    description: "Input tokens processed by the Embeddings API",
    capability: "embeddings",
    metric: "input",
  },
  {
    name: "embedding-model-tokens",
    title: "Embedding tokens by model",
    unit: "tokens",
    description: "Embedding input tokens by reported model",
    capability: "embeddings",
    metric: "input",
    group: "model",
  },
  {
    name: "moderation-requests",
    title: "Moderation requests",
    unit: "requests",
    description: "Requests reported by the Moderations export",
    capability: "moderations",
    metric: "modelRequests",
  },
  {
    name: "moderation-tokens",
    title: "Moderation input tokens",
    unit: "tokens",
    description: "Input tokens processed by the Moderations API",
    capability: "moderations",
    metric: "input",
  },
  {
    name: "images",
    title: "Images processed",
    unit: "images",
    description: "Images processed by the Images API",
    capability: "images",
    metric: "images",
  },
  {
    name: "image-requests",
    title: "Image requests",
    unit: "requests",
    description: "Model requests reported by the Images export",
    capability: "images",
    metric: "modelRequests",
  },
  {
    name: "audio-speech-characters",
    title: "Speech characters",
    unit: "characters",
    description: "Characters processed by the Audio Speeches API",
    capability: "audio_speeches",
    metric: "characters",
  },
  {
    name: "transcription-duration",
    title: "Transcribed audio",
    unit: "seconds",
    description: "Audio duration processed by the Audio Transcriptions API",
    capability: "audio_transcriptions",
    metric: "seconds",
  },
  {
    name: "code-interpreter-sessions",
    title: "Code Interpreter sessions",
    unit: "sessions",
    description: "Sessions reported by the Code Interpreter export",
    capability: "code_interpreter_sessions",
    metric: "num_sessions",
  },
  {
    name: "hosted-containers",
    title: "Hosted containers",
    unit: "containers",
    description: "Containers reported by the Hosted Containers export",
    capability: "hosted_containers",
    metric: "num_containers",
  },
  {
    name: "hosted-container-requests",
    title: "Hosted container requests",
    unit: "requests",
    description: "Requests reported by the Hosted Containers export",
    capability: "hosted_containers",
    metric: "containerRequests",
  },
  {
    name: "hosted-container-duration",
    title: "Hosted container duration",
    unit: "seconds",
    description: "Runtime reported by the Hosted Containers export",
    capability: "hosted_containers",
    metric: "seconds",
  },
  {
    name: "file-searches",
    title: "File search calls",
    unit: "calls",
    description: "Tool calls reported by the File Search export",
    capability: "file_searches",
    metric: "num_requests",
  },
  {
    name: "web-searches",
    title: "Web search calls",
    unit: "calls",
    description: "Tool calls reported by the Web Search export",
    capability: "web_searches",
    metric: "num_requests",
  },
  {
    name: "web-search-model-requests",
    title: "Web search model requests",
    unit: "requests",
    description: "Model requests reported by the Web Search export",
    capability: "web_searches",
    metric: "num_model_requests",
  },
];

function platformInRange(date: string, from: string, to: string): boolean {
  return (!from || date >= from) && (!to || date <= to);
}

function platformObservationPeriod(date: string, mode: UsageTrendMode): string {
  if (mode !== "weekly") return date;
  const monday = new Date(`${date}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

function addPlatformPointContext(
  target: PlatformPointContext,
  source: PlatformPointContext | undefined,
): void {
  for (const [key, value] of Object.entries(source ?? {})) target[key] = (target[key] ?? 0) + value;
}

function displayPlatformEstimate(value: number): string {
  return value > 0 && value < 0.00000001 ? "<0.00000001" : platformEstimate.format(value);
}

function platformPointDetail(
  context: PlatformPointContext,
  metric: string,
  mode: UsageTrendMode,
  view: string,
  displayCost: (value: number) => string,
): string {
  const detail = Object.entries(platformContextLabels).flatMap(([key, label]) =>
    key === metric || context[key] === undefined
      ? []
      : [`${label} · ${platformNumber.format(context[key])}`],
  );
  if (context.cacheInput > 0) {
    const hits = platformNumber.format(context.cacheHits);
    const measured = platformNumber.format(context.cacheInput);
    detail.push(
      metric === "cacheHits"
        ? `${hits} cached / ${measured} measured input tokens`
        : `Cache hit rate · ${platformPercent.format((100 * context.cacheHits) / context.cacheInput)}% (${hits} / ${measured} measured input tokens)`,
    );
  }
  if (context.estimatedTokenCostUsd !== undefined) {
    const basis = [
      context.decisionsInput ? "Decisions input rates" : "catalog rates",
      context.assumedStandardRate ? "Standard assumed for unreported tier" : "",
      context.assumedShortContext
        ? "short context assumed where request sizes are unavailable"
        : "",
      context.unreportedCacheWrites ? "unreported cache writes priced as ordinary input" : "",
      context.unpricedUsage || context.unpricedImageCount ? "partial" : "",
    ]
      .filter(Boolean)
      .join(", ");
    detail.push(
      `Estimated token cost · ${displayCost(context.estimatedTokenCostUsd)} USD (${basis})`,
    );
  } else if (context.unpricedUsage)
    detail.push("Estimated token cost · unavailable for recorded usage");
  for (const [capability, { label, basis }] of Object.entries(platformUnitPrices)) {
    const estimated = context[capability + "_costUsd"];
    if (estimated !== undefined)
      detail.push(
        `${label} · ${displayCost(estimated)} USD (${basis}${context.unpricedUnitUsage ? ", partial" : ""})`,
      );
  }
  if (
    context.unpricedUnitUsage &&
    !Object.keys(platformUnitPrices).some(
      (capability) => context[capability + "_costUsd"] !== undefined,
    )
  ) {
    const reason = view.startsWith("platform-audio-speech")
      ? "no published character rate for the recorded model"
      : view.startsWith("platform-transcription")
        ? "model-specific duration rate unavailable"
        : view.startsWith("platform-file-search") || view.startsWith("platform-web-search")
          ? "tool call count unavailable"
          : "billable session duration and memory tier unavailable";
    detail.push(`Estimated cost · unavailable (${reason})`);
  }
  if (context.unpricedImageCount)
    detail.push(
      context.estimatedTokenCostUsd === undefined
        ? "Estimated image cost · unavailable for image counts alone (requires model token usage)"
        : "Some image rows report counts only",
    );
  if (context.complimentaryTokens) {
    detail.push(
      `Complimentary tokens · ${platformNumber.format(context.complimentaryTokens)} at 0.00 USD`,
    );
    if (
      context.total > context.complimentaryTokens &&
      context.estimatedPaidTokenCostUsd !== undefined
    ) {
      const charge = displayCost(context.estimatedPaidTokenCostUsd);
      detail.push(
        `Estimated token charge after incentive · ${charge} USD${context.unpricedPaidUsage ? " (partial)" : ""}`,
      );
    }
  }
  if (mode === "cumulative") detail.push("Running total for selected dates");
  return detail.join("\n") || "Platform organization, UTC";
}

function platformChart(
  view: string,
  viewLabel: string,
  name: string,
  title: string,
  unit: string,
  description: string,
  rows: PlatformObservation[],
  mode: UsageTrendMode,
  metric: string,
): PlatformSeries {
  const periods = new Map<string, { value?: number; context: PlatformPointContext }>();
  const ratio = unit === "%";
  for (const { date, value, context } of rows) {
    const period = platformObservationPeriod(date, mode);
    const bucket = periods.get(period) ?? { context: {} };
    if (value !== undefined) bucket.value = (bucket.value ?? 0) + value;
    addPlatformPointContext(bucket.context, context);
    periods.set(period, bucket);
  }
  let total = 0;
  const running: PlatformPointContext = {};
  const points = [...periods]
    .sort(([first], [second]) => first.localeCompare(second))
    .flatMap(([date, { value, context }]) => {
      total += value ?? 0;
      addPlatformPointContext(running, context);
      if (value === undefined) return [];
      const numerator = mode === "cumulative" ? total : value;
      const pointContext = mode === "cumulative" ? running : context;
      const detail = platformPointDetail(pointContext, metric, mode, view, displayPlatformEstimate);
      const interactiveDetail = platformPointDetail(
        pointContext,
        metric,
        mode,
        view,
        formatObservationMoney,
      );
      return [
        {
          date,
          value: ratio ? 100 * (numerator / pointContext.cacheInput) : numerator,
          detail,
          interactiveDetail,
        },
      ];
    });
  const summary = ratio
    ? `${platformNumber.format(100 * (total / running.cacheInput))}% across ${platformNumber.format(running.cacheInput)} measured input tokens`
    : `${platformNumber.format(total)} ${unit} in the selected dates`;
  return {
    view,
    viewLabel,
    name,
    title,
    unit,
    description,
    mode,
    points,
    summary,
    ...(metric === "billedCost" ? { billedTotal: total } : {}),
  };
}

function platformReportedSeconds(metrics: PlatformActivityRow["metrics"]): number | undefined {
  return (
    metrics.seconds ??
    metrics.duration_seconds ??
    (metrics.duration_minutes !== undefined
      ? metrics.duration_minutes * 60
      : metrics.duration_hours === undefined
        ? undefined
        : metrics.duration_hours * 3_600)
  );
}

function platformActivityContext({
  capability,
  metrics,
  pricing,
}: PlatformReportActivity): PlatformPointContext {
  const tokens = platformTokenMeasures(metrics);
  const seconds = platformReportedSeconds(metrics);
  const context = {
    input: tokens.input,
    output: tokens.output,
    total: tokens.total,
    cached: tokens.cached,
    cacheWrite: tokens.cacheWrite,
    reasoning: tokens.reasoning,
    cacheInput: tokens.cacheInput,
    cacheHits: tokens.cacheHits,
    modelRequests:
      capability === "web_searches"
        ? undefined
        : (metrics.num_model_requests ??
          (capability === "hosted_containers" || capability === "file_searches"
            ? undefined
            : metrics.num_requests)),
    containerRequests:
      capability === "hosted_containers"
        ? (metrics.num_container_requests ?? metrics.num_requests)
        : undefined,
    seconds,
    images: metrics.images,
    characters: metrics.characters,
    num_sessions: metrics.num_sessions,
    num_containers: metrics.num_containers,
    num_requests:
      capability === "file_searches" || capability === "web_searches"
        ? metrics.num_requests
        : undefined,
    num_model_requests: capability === "web_searches" ? metrics.num_model_requests : undefined,
    ...pricing,
  };
  return Object.fromEntries(
    Object.entries(context).filter((entry): entry is [string, number] => entry[1] !== undefined),
  );
}

function platformMetricSeries(
  definition: PlatformChartDefinition,
  activity: (PlatformReportActivity & { context: PlatformPointContext })[],
  from: string,
  to: string,
  mode: UsageTrendMode,
): PlatformSeries[] {
  const { name, title, unit, description, metric, group } = definition;
  const view = `platform-${name}`;
  const key = metric === "cacheRate" ? "cacheHits" : metric;
  const groups = new Map<string, PlatformObservation[]>();
  for (const { date, dimensions, context } of activity) {
    const label = group ? (dimensions[group] ?? "") : "";
    const values = groups.get(label) ?? [];
    values.push({ date, context, value: context[key] });
    groups.set(label, values);
  }
  for (const [label, rows] of groups)
    if (!rows.some(({ value }) => value !== undefined)) groups.delete(label);
  if (group && ![...groups.keys()].some(Boolean)) return [];
  const charts: PlatformSeries[] = [];
  const addChart = (chartName: string, chartTitle: string, values: PlatformObservation[]) => {
    const rows = values.filter(({ date }) => platformInRange(date, from, to));
    if (!rows.some(({ value }) => value !== undefined)) return;
    const chart = platformChart(
      view,
      title,
      chartName,
      chartTitle,
      unit,
      description,
      rows,
      mode,
      key,
    );
    if (unit === "%") {
      chart.periodRange = {
        from: from ? platformObservationPeriod(from, mode) : chart.points[0].date,
        to: to ? platformObservationPeriod(to, mode) : chart.points.at(-1)!.date,
      };
    }
    charts.push(chart);
  };
  if (!group) {
    addChart(view, `Platform ${title[0].toLowerCase()}${title.slice(1)}`, groups.get("") ?? []);
    return charts;
  }

  const measure = (rows: PlatformObservation[]) =>
    Math.abs(rows.reduce((total, { value }) => total + (value ?? 0), 0));
  const ranked = [...groups]
    .map(([label, rows]) => ({ label, rows, total: measure(rows) }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  const limit = 8;
  for (const [index, { label, rows }] of ranked.slice(0, limit).entries()) {
    const display = label.startsWith("fine-tuned/")
      ? `${label.slice("fine-tuned/".length)} (fine-tuned)`
      : label || "Unreported";
    const slug = display
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60);
    addChart(`${view}-${index + 1}-${slug || "other"}`, `${title} · ${display}`, rows);
  }
  if (ranked.length > limit)
    addChart(
      `${view}-other`,
      `${title} · Other`,
      ranked.slice(limit).flatMap(({ rows }) => rows),
    );
  return charts;
}

export function platformSeries(
  platform: PlatformReportData | undefined,
  from = "",
  to = "",
  mode: UsageTrendMode = "daily",
  selectedView?: string,
): PlatformSeries[] {
  if (!platform) return [];
  const definitions = selectedView
    ? platformChartDefinitions.filter(({ name }) => `platform-${name}` === selectedView)
    : platformChartDefinitions;
  const selectedCapabilities = new Set(definitions.map(({ capability }) => capability));
  const capabilities = new Map<
    string,
    (PlatformReportActivity & { context: PlatformPointContext })[]
  >();
  for (const row of platform.activity) {
    if (!selectedCapabilities.has(row.capability)) continue;
    const rows = capabilities.get(row.capability) ?? [];
    rows.push({
      ...row,
      dimensions: platformReportDimensions(row.dimensions),
      context: platformActivityContext(row),
    });
    capabilities.set(row.capability, rows);
  }
  const charts = definitions.flatMap((definition) => {
    const activity = capabilities.get(definition.capability);
    return activity ? platformMetricSeries(definition, activity, from, to, mode) : [];
  });
  const currencies = new Map<string, PlatformObservation[]>();
  for (const { date, amount, currency } of platform.costs) {
    if (!platformInRange(date, from, to) || !/^[a-z]{3}$/i.test(currency)) continue;
    const unit = currency.toUpperCase();
    if (selectedView && selectedView !== `platform-cost-${unit.toLowerCase()}`) continue;
    const rows = currencies.get(unit) ?? [];
    rows.push({ date, value: amount });
    currencies.set(unit, rows);
  }
  for (const [currency, rows] of [...currencies].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    const view = `platform-cost-${currency.toLowerCase()}`;
    const label = `Billed cost (${currency})`;
    charts.push(
      platformChart(
        view,
        label,
        view,
        `Platform billed cost (${currency})`,
        currency,
        "Organization Costs export, including signed adjustments",
        rows,
        mode,
        "billedCost",
      ),
    );
  }
  return charts;
}

export function platformViews(
  platform: PlatformAnalytics | undefined,
): { name: string; label: string }[] {
  return [...new Map(platformSeries(platform).map(({ view, viewLabel }) => [view, viewLabel]))].map(
    ([name, label]) => ({ name, label }),
  );
}

function platformIssueMessage(message: string): string {
  return message.replace(
    /\b(?:sk|org|proj(?:ect)?|user|key|vs|acct|sess|thread|resp|file|asst)[-_][a-z0-9][a-z0-9_-]*\b/gi,
    "[redacted]",
  );
}

function estimatePlatformTokenCost(
  row: PlatformActivityRow,
  model: string | undefined,
  catalog: ModelCatalog,
  complimentary: boolean,
): PlatformPointContext | undefined {
  if (!model || model.startsWith("fine-tuned/")) return undefined;
  const { date, dimensions, metrics, capability } = row;
  const decisions = capability === "decisions";
  const serviceTier = dimensions.serviceTier?.toLowerCase();
  const assumedStandardRate =
    !serviceTier || serviceTier === "unknown" || serviceTier === "unreported";
  let tier: PricingTier;
  if (decisions) tier = "standard";
  else if (dimensions.batch || serviceTier === "batch") tier = "batch";
  else if (
    serviceTier === "default" ||
    serviceTier === "standard" ||
    assumedStandardRate ||
    complimentary
  )
    tier = "standard";
  else if (serviceTier === "fast" || serviceTier === "priority") tier = "priority";
  else if (serviceTier === "flex" || serviceTier === "ultrafast") tier = serviceTier;
  else return undefined;
  const pricing = pricingAt(catalog, model, date);
  if (!pricing || (decisions && pricing.model !== "gpt-6-luna")) return undefined;
  const { input, output, cached, cacheWrite } = platformTokenMeasures(metrics);
  if (input === undefined || input < 0) return undefined;
  const contextRates =
    pricing.tiers?.[tier] ?? (tier === "standard" ? { short: pricing } : undefined);
  if (!contextRates) return undefined;
  const mayUseLongContext = Boolean(contextRates.long) && input > LONG_CONTEXT_THRESHOLD;
  const requests = metrics.num_model_requests ?? metrics.num_requests;
  const rates = mayUseLongContext && requests === 1 ? contextRates.long! : contextRates.short;
  const estimate: PlatformPointContext = {};
  if (assumedStandardRate && tier === "standard") estimate.assumedStandardRate = 1;
  if (mayUseLongContext && requests !== 1) estimate.assumedShortContext = 1;
  if (capability === "embeddings") {
    estimate.estimatedTokenCostUsd = (input * rates.inputPerMillion) / 1_000_000;
    return estimate;
  }
  if ((!decisions && output === undefined) || (output ?? 0) < 0 || (cached ?? 0) < 0)
    return undefined;
  if (
    !decisions &&
    metrics.total_tokens !== undefined &&
    metrics.total_tokens !== input + (output ?? 0)
  )
    return undefined;
  if (
    [
      metrics.input_audio_tokens,
      metrics.input_cached_audio_tokens,
      metrics.output_audio_tokens,
    ].some((value) => value)
  )
    return undefined;
  const imageOutput = metrics.output_image_tokens;
  if (imageOutput && (imageOutput !== output || rates.imageInputPerMillion === undefined))
    return undefined;
  if (
    rates.imageInputPerMillion !== undefined &&
    (metrics.output_text_tokens || (imageOutput !== undefined && imageOutput !== output))
  )
    return undefined;
  const reportedUncached = metrics.input_uncached_tokens;
  const cachedReads =
    cached ??
    (reportedUncached !== undefined && cacheWrite !== undefined
      ? input - reportedUncached - cacheWrite
      : input === 0
        ? 0
        : undefined);
  if (cachedReads === undefined || cachedReads < 0) return undefined;
  if (
    cacheWrite === undefined &&
    reportedUncached === undefined &&
    input > cachedReads &&
    (rates.cacheWritePerMillion !== undefined || rates.cacheWrite12hPerMillion !== undefined)
  ) {
    if (!decisions) return undefined;
    estimate.unreportedCacheWrites = 1;
  }
  const writes =
    cacheWrite ?? (reportedUncached === undefined ? 0 : input - cachedReads - reportedUncached);
  const observed30m = metrics.input_cache_write_30m_tokens;
  const observed12h = metrics.input_cache_write_12h_tokens;
  if (writes !== 0 && observed30m === undefined && observed12h === undefined) return undefined;
  const writes30m = observed30m ?? writes - (observed12h ?? 0);
  const writes12h = observed12h ?? writes - writes30m;
  const uncached = input - cachedReads - writes;
  if (
    uncached < 0 ||
    writes30m < 0 ||
    writes12h < 0 ||
    writes30m + writes12h !== writes ||
    (reportedUncached !== undefined && uncached !== reportedUncached)
  )
    return undefined;
  if (
    (cachedReads && rates.cachedInputPerMillion === undefined) ||
    (writes30m && rates.cacheWritePerMillion === undefined) ||
    (writes12h && rates.cacheWrite12hPerMillion === undefined)
  )
    return undefined;
  const imageInput = metrics.input_image_tokens ?? 0;
  const cachedImage = metrics.input_cached_image_tokens ?? 0;
  if (imageInput < 0 || imageInput > uncached || cachedImage < 0 || cachedImage > cachedReads)
    return undefined;
  if (
    (imageInput && rates.imageInputPerMillion === undefined) ||
    (cachedImage && rates.cachedImageInputPerMillion === undefined)
  )
    return undefined;
  if (decisions) estimate.decisionsInput = 1;
  estimate.estimatedTokenCostUsd =
    ((uncached - imageInput) * rates.inputPerMillion +
      (cachedReads - cachedImage) * (rates.cachedInputPerMillion ?? 0) +
      imageInput * (rates.imageInputPerMillion ?? 0) +
      cachedImage * (rates.cachedImageInputPerMillion ?? 0) +
      writes30m * (rates.cacheWritePerMillion ?? 0) +
      writes12h * (rates.cacheWrite12hPerMillion ?? 0) +
      (decisions ? 0 : (output ?? 0) * rates.outputPerMillion)) /
    1_000_000;
  return estimate;
}

const speechCharacterPrices = new Map([
  ["tts-1", 15],
  ["tts-1-hd", 30],
]);
const transcriptionMinutePrices = new Map([
  ["whisper-1", 0.006],
  ["whisper", 0.006],
  ["gpt-transcribe", 0.0045],
  ["gpt-4o-transcribe", 0.006],
  ["gpt-4o-mini-transcribe", 0.003],
  ["gpt-4o-transcribe-diarize", 0.006],
  ["gpt-realtime-translate", 0.034],
  ["gpt-live-transcribe", 0.017],
  ["gpt-realtime-whisper", 0.017],
]);

function platformUnitPrice(
  { capability, date, metrics }: PlatformActivityRow,
  model: string | undefined,
): PlatformPointContext | undefined {
  const price = (
    key: PlatformUnitPrice,
    units: number | undefined,
    rate: number | undefined,
  ): PlatformPointContext => {
    if (units === 0) return { [key + "_costUsd"]: 0 };
    return units === undefined || units < 0 || rate === undefined
      ? { unpricedUnitUsage: 1 }
      : { [key + "_costUsd"]: units * rate };
  };
  switch (capability) {
    case "web_searches":
      return price(capability, metrics.num_requests, 10 / 1_000);
    case "file_searches":
      return price(capability, metrics.num_requests, 2.5 / 1_000);
    case "moderations":
      return { moderations_costUsd: 0 };
    case "audio_speeches": {
      const rate = speechCharacterPrices.get(model?.toLowerCase() ?? "");
      return price(
        capability,
        metrics.characters,
        rate === undefined ? undefined : rate / 1_000_000,
      );
    }
    case "audio_transcriptions": {
      const base = model?.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, "") ?? "";
      const rate = transcriptionMinutePrices.get(base);
      return price(
        capability,
        platformReportedSeconds(metrics),
        rate === undefined ? undefined : rate / 60,
      );
    }
    case "code_interpreter_sessions":
      return price(capability, metrics.num_sessions, date < "2026-06-02" ? 0.03 : undefined);
    case "hosted_containers":
      return { unpricedUnitUsage: 1 };
    default:
      return undefined;
  }
}

export function summarizePlatformForReport(
  platform: PlatformAnalytics,
  catalog?: ModelCatalog,
): PlatformReportData {
  // Keep the report's public breakdowns and remove identity dimensions before embedding
  const byDate = new Map<string, PlatformReportActivity>();
  for (const activity of platform.activity) {
    const { date, capability, dimensions: rawDimensions, metrics } = activity;
    const dimensions = platformReportDimensions(rawDimensions);
    const key = JSON.stringify([date, capability, dimensions, platformMetricGroup(metrics)]);
    const row: PlatformReportActivity = byDate.get(key) ?? {
      date,
      capability,
      dimensions,
      metrics: {},
    };
    for (const [metric, value] of Object.entries(metrics))
      row.metrics[metric] = (row.metrics[metric] ?? 0) + value;
    const { total } = platformTokenMeasures(metrics);
    const tokenPrices = ["completions", "embeddings", "decisions", "images"].includes(capability);
    if (
      tokenPrices &&
      (total === undefined
        ? (metrics.num_model_requests ?? metrics.num_requests ?? metrics.images)
        : total > 0)
    ) {
      const serviceTier = dimensions.serviceTier?.toLowerCase();
      const complimentary =
        serviceTier === "incentivized-tier" || serviceTier === "data-sharing-incentive-tier";
      const price = estimatePlatformTokenCost(
        activity,
        dimensions.model,
        (catalog ??= bundledPricingCatalog()),
        complimentary,
      );
      const estimate =
        price ??
        (capability === "images" && total === undefined
          ? { unpricedImageCount: 1 }
          : { unpricedUsage: 1 });
      if (complimentary && total !== undefined) estimate.complimentaryTokens = total;
      if (!complimentary && price) estimate.estimatedPaidTokenCostUsd = price.estimatedTokenCostUsd;
      if (!complimentary && !price) estimate.unpricedPaidUsage = 1;
      addPlatformPointContext((row.pricing ??= {}), estimate);
    }
    const unitPrice = platformUnitPrice(activity, dimensions.model);
    if (unitPrice) addPlatformPointContext((row.pricing ??= {}), unitPrice);
    byDate.set(key, row);
  }
  const { from, to, available, status, retrievedAt } = platform;
  return {
    from,
    to,
    available,
    status,
    retrievedAt,
    activity: [...byDate.values()],
    costs: platform.costs.map(({ date, amount, currency }) => ({ date, amount, currency })),
    coverage: platform.coverage.map(
      ({ kind, capability, source, from, to, retrievedAt, provisional }) => ({
        kind,
        capability,
        source,
        from,
        to,
        retrievedAt,
        provisional,
      }),
    ),
    issues: platform.issues.map(({ kind, capability, source, from, to, code, message }) => ({
      kind,
      capability,
      source,
      from,
      to,
      code,
      message: platformIssueMessage(message),
    })),
  };
}

function platformCoverageRows(platform: PlatformAnalytics, from: string, to: string) {
  const firstDay = from || platform.from;
  const lastDay = to || platform.to;
  const periodDays = Math.max(1, (Date.parse(lastDay) - Date.parse(firstDay)) / 86_400_000 + 1);
  const coverage = new Map<
    PlatformCapability | "costs",
    { days: number; sources: Set<string>; provisional: boolean }
  >();
  for (const window of platform.coverage) {
    const first = from && from > window.from ? from : window.from;
    const last = to && to < window.to ? to : window.to;
    if (first > last) continue;
    const key = window.capability ?? "costs";
    const track = coverage.get(key) ?? { days: 0, sources: new Set<string>(), provisional: false };
    track.days += (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1;
    track.sources.add(window.source);
    track.provisional ||= window.provisional === true;
    coverage.set(key, track);
  }
  const totals = new Map<string, Record<string, number>>();
  for (const { date, capability, metrics } of platform.activity) {
    if (!platformInRange(date, from, to)) continue;
    const total = totals.get(capability) ?? {};
    for (const [metric, value] of Object.entries(metrics))
      total[metric] = (total[metric] ?? 0) + value;
    totals.set(capability, total);
  }
  const issues = new Map<string, Set<string>>();
  for (const issue of platform.issues) {
    if ((from && issue.to < from) || (to && issue.from > to)) continue;
    const key = issue.capability ?? (issue.kind === "costs" ? "costs" : "activity");
    const messages = issues.get(key) ?? new Set<string>();
    messages.add(platformIssueMessage(issue.message));
    issues.set(key, messages);
  }
  const tracks = [...new Set([...coverage.keys(), ...totals.keys(), ...issues.keys()])].sort();
  return tracks.map((track) => {
    const counted = coverage.get(track as PlatformCapability | "costs");
    const days = counted?.days ?? 0;
    const label = track.replaceAll("_", " ");
    const headline = `${platformNumber.format(days)} / ${platformNumber.format(periodDays)} days${counted?.provisional ? " · current day in progress" : ""}`;
    const metrics = Object.entries(totals.get(track) ?? {})
      .sort()
      .map(([metric, value]) => `${metric.replaceAll("_", " ")} · ${platformNumber.format(value)}`);
    const messages = [...(issues.get(track) ?? [])];
    return {
      label,
      headline,
      days,
      periodDays,
      issues: messages.length > 0,
      tip: [
        label,
        headline,
        counted ? `Source · ${[...counted.sources].sort().join(", ")}` : "",
        ...metrics,
        ...messages,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  });
}

export function renderPlatformCoverageSvg(
  platform: PlatformAnalytics,
  from: string,
  to: string,
  theme: UsageTheme,
  interactive = false,
): string {
  const rows = platformCoverageRows(platform, from, to);
  if (!rows.length) return "";
  const { colors } = theme;
  const width = 900,
    left = 210,
    trackWidth = 470,
    step = 27,
    top = interactive ? 9 : 57;
  const height = top + rows.length * step + 12;
  const marks = rows
    .map(({ label, headline, days, periodDays, issues, tip }, index) => {
      const y = top + index * step;
      const text = `<text x="${left - 10}" y="${y + 15}" text-anchor="end">${escapeHtml(label)}</text><text x="${left + trackWidth + 10}" y="${y + 15}" fill="${issues ? colors.accent2 : colors.text}">${escapeHtml(headline)}</text>`;
      const bars = `<rect x="${left}" y="${y + 4}" width="${trackWidth}" height="15" rx="3" fill="${colors.panel2}"/><rect x="${left}" y="${y + 4}" width="${trackWidth * Math.min(1, days / periodDays)}" height="15" rx="3" fill="${colors.accent}"/>`;
      const hover = interactive
        ? `<rect class="hit" x="4" y="${y}" width="${width - 8}" height="${step}" data-tip="${escapeHtml(tip).replaceAll("\n", "&#10;")}"/>`
        : `<title>${escapeHtml(tip)}</title>`;
      return `<g>${text}${bars}${hover}</g>`;
    })
    .join("");
  const head = interactive
    ? ""
    : `<rect width="100%" height="100%" fill="${colors.bg}"/><text x="20" y="33" fill="${colors.text}" font-size="18" font-weight="700">Organization export coverage</text>`;
  const access = interactive
    ? 'role="group" tabindex="0" aria-describedby="chartKeyboardHint"'
    : 'role="img"';
  return `<svg id="observation-platform-coverage" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${access} aria-label="Organization export coverage"><g font-family="${escapeHtml(theme.fonts.ui)}" font-size="12" fill="${colors.muted}">${head}${marks}</g></svg>`;
}

export function platformReportRuntimeSource(): string {
  return `const { platformSeries, renderPlatformCoverageSvg } = (() => {
const platformNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const platformPercent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const platformEstimate = new Intl.NumberFormat("en-US", ${JSON.stringify(platformEstimateOptions)});
const platformUnitPrices = ${JSON.stringify(platformUnitPrices)};
const platformContextLabels = ${JSON.stringify(platformContextLabels)};
const platformChartDefinitions = ${JSON.stringify(platformChartDefinitions)};
${[escapeHtml, isPublicPlatformLabel, platformReportDimensions, sumReportedPlatformMetrics, pairedMetricCoverage, platformTokenMeasures, platformInRange, platformObservationPeriod, addPlatformPointContext, formatObservationMoney, displayPlatformEstimate, platformPointDetail, platformChart, platformReportedSeconds, platformActivityContext, platformMetricSeries, platformSeries, platformIssueMessage, platformCoverageRows, renderPlatformCoverageSvg].map((fn) => fn.toString()).join("\n")}
return { platformSeries, renderPlatformCoverageSvg };
})();`;
}
