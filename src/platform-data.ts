import { createHmac } from "node:crypto";

export const PLATFORM_CAPABILITIES = [
  "completions",
  "decisions",
  "embeddings",
  "moderations",
  "images",
  "audio_speeches",
  "audio_transcriptions",
  "vector_stores",
  "code_interpreter_sessions",
  "hosted_containers",
  "file_searches",
  "web_searches",
] as const;

export type PlatformCapability = (typeof PLATFORM_CAPABILITIES)[number];
export type PlatformSource = "dashboard" | "public" | "import";
export type PlatformTrack = PlatformCapability | "costs";
export type PlatformDimensions = {
  project?: string;
  user?: string;
  apiKey?: string;
  model?: string;
  batch?: boolean;
  serviceTier?: string;
  apiSource?: string;
  size?: string;
  source?: string;
  vectorStore?: string;
  contextLevel?: string;
};
export type PlatformActivityRow = {
  date: string;
  capability: PlatformCapability;
  dimensions: PlatformDimensions;
  metrics: Record<string, number>;
};
export type PlatformTokenMeasures = {
  input?: number;
  output?: number;
  total?: number;
  cached?: number;
  cacheWrite?: number;
  reasoning?: number;
  cacheInput?: number;
  cacheHits?: number;
  reasoningMetricOutput?: number;
  reasoningForRate?: number;
};
export type PlatformCostRow = { date: string; amount: number; currency: string };
export type PlatformCoverage = {
  kind: "activity" | "costs";
  capability?: PlatformCapability;
  source: PlatformSource;
  from: string;
  to: string;
  retrievedAt: string;
  provisional?: true;
};
export type PlatformIssue = {
  kind: "activity" | "costs";
  capability?: PlatformCapability;
  source?: PlatformSource;
  from: string;
  to: string;
  code: "authorization" | "unsupported" | "request" | "response" | "cache" | "date" | "import";
  message: string;
};
export type PlatformAnalytics = {
  from: string;
  to: string;
  scope?: string;
  credentialLabel?: string;
  available: boolean;
  status: "available" | "partial" | "unavailable";
  retrievedAt?: string;
  activity: PlatformActivityRow[];
  costs: PlatformCostRow[];
  coverage: PlatformCoverage[];
  issues: PlatformIssue[];
};

export type PlatformSources = {
  platform?: PlatformAnalytics;
  platformSources?: PlatformAnalytics[];
};

export function platformSnapshots({
  platform,
  platformSources,
}: PlatformSources): PlatformAnalytics[] {
  return platform ? [platform, ...(platformSources ?? [])] : (platformSources ?? []);
}

export function platformSourceArtifactName(name: string, index: number): string {
  return index > 0 ? `platform-source-${index + 1}-${name.replace(/^platform-/, "")}` : name;
}

export type PlatformMinuteRow = Omit<PlatformActivityRow, "date" | "capability"> & {
  timestamp: number;
};
type CostObservation = PlatformCostRow & { group?: string };
type RecordValue = Record<string, unknown>;

const METRICS = [
  "num_model_requests",
  "num_requests",
  "input_tokens",
  "input_cached_tokens",
  "input_uncached_tokens",
  "output_tokens",
  "reasoning_tokens",
  "output_reasoning_tokens",
  "total_tokens",
  "input_audio_tokens",
  "input_cached_audio_tokens",
  "input_image_tokens",
  "input_cached_image_tokens",
  "input_text_tokens",
  "input_cached_text_tokens",
  "output_audio_tokens",
  "output_image_tokens",
  "output_text_tokens",
  "input_cache_write_12h_tokens",
  "input_cache_write_30m_tokens",
  "input_cache_write_tokens",
  "images",
  "characters",
  "seconds",
  "usage_bytes",
  "num_sessions",
  "num_containers",
  "num_container_requests",
  "duration_seconds",
  "duration_minutes",
  "duration_hours",
] as const;

export const DAY_SECONDS = 86_400;

export function dayStart(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) / 1_000;
}

export function utcDate(seconds: number): string {
  return new Date(seconds * 1_000).toISOString().slice(0, 10);
}

export function validPlatformDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = dayStart(value);
  return Number.isFinite(timestamp) && utcDate(timestamp) === value;
}

export function nextDay(date: string): string {
  return utcDate(dayStart(date) + DAY_SECONDS);
}

export function platformRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function metricNumber(value: unknown): number | undefined {
  if (typeof value === "string" && /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
    value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function timestampSeconds(value: unknown): number | undefined {
  const numeric = metricNumber(value);
  if (numeric !== undefined) {
    const seconds = numeric < 100_000_000_000 ? numeric : numeric / 1_000;
    return seconds >= 0 && seconds < 253_402_300_800 ? seconds : undefined;
  }
  if (typeof value !== "string") return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp >= 0 && timestamp < 253_402_300_800_000
    ? timestamp / 1_000
    : undefined;
}

function normalizedName(column: string): string {
  return column
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

function normalizeColumns(row: RecordValue): RecordValue {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [normalizedName(key), value]),
  );
}

function opaqueDimension(type: string, value: unknown, salt: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return createHmac("sha256", salt)
    .update(type)
    .update("\0")
    .update(value)
    .digest("hex")
    .slice(0, 20);
}

export function isPublicPlatformLabel(label: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(label) &&
    !/(?:^|[/.])(?:org[-_]|proj(?:ect)?[-_]|user[-_]|key[-_]|sk[-_]|vs[-_])/i.test(label)
  );
}

function metricLabel(value: unknown, salt: string, type: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const label = value.trim();
  if (isPublicPlatformLabel(label)) return label;
  return `${type}-${opaqueDimension(type, label, salt)}`;
}

function modelLabel(value: unknown, salt: string): string | undefined {
  if (typeof value === "string" && value.startsWith("ft:")) {
    const model = metricLabel(value.split(":")[1], salt, "model") ?? "custom";
    return `ft:${model}:${opaqueDimension("model", value, salt)}`;
  }
  return metricLabel(value, salt, "model");
}

export function sumReportedPlatformMetrics(...values: (number | undefined)[]): number | undefined {
  return values.some((value) => value !== undefined)
    ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
    : undefined;
}

export function pairedMetricCoverage(
  total: number | undefined,
  subset: number | undefined,
): "missing" | "negative" | "excess" | "zero" | "paired" {
  if (
    total === undefined ||
    subset === undefined ||
    !Number.isFinite(total) ||
    !Number.isFinite(subset)
  )
    return "missing";
  if (subset < 0) return "negative";
  if (subset > total) return "excess";
  return total === 0 ? "zero" : "paired";
}

export function platformTokenMeasures(
  metrics: PlatformActivityRow["metrics"],
): PlatformTokenMeasures {
  const input = metrics.input_tokens;
  const output =
    metrics.output_tokens ??
    sumReportedPlatformMetrics(
      metrics.output_text_tokens,
      metrics.output_audio_tokens,
      metrics.output_image_tokens,
    );
  const cached = metrics.input_cached_tokens;
  const reasoning = metrics.output_reasoning_tokens ?? metrics.reasoning_tokens;
  // The aggregate input field includes cached reads and writes across input modalities
  const hasCacheRate = pairedMetricCoverage(input, cached) === "paired";
  const reasoningCoverage = pairedMetricCoverage(output, reasoning);
  const hasReasoningPair = reasoningCoverage === "paired" || reasoningCoverage === "zero";
  return {
    input,
    output,
    total: metrics.total_tokens ?? sumReportedPlatformMetrics(input, output),
    cached,
    cacheWrite:
      metrics.input_cache_write_tokens ??
      sumReportedPlatformMetrics(
        metrics.input_cache_write_30m_tokens,
        metrics.input_cache_write_12h_tokens,
      ),
    reasoning,
    cacheInput: hasCacheRate ? input : undefined,
    cacheHits: hasCacheRate ? cached : undefined,
    reasoningMetricOutput: hasReasoningPair ? output : undefined,
    reasoningForRate: hasReasoningPair ? reasoning : undefined,
  };
}

export function platformMetricGroup(metrics: PlatformActivityRow["metrics"]): string {
  // Keep distinct kinds of incomplete pairs apart so invalid counts cannot cancel into a valid aggregate
  const { input, output, cached, reasoning } = platformTokenMeasures(metrics);
  return JSON.stringify([
    Object.keys(metrics).sort(),
    pairedMetricCoverage(input, cached),
    pairedMetricCoverage(output, reasoning),
  ]);
}

export function platformReportDimensions(dimensions: PlatformDimensions): PlatformDimensions {
  const label = (value: string | undefined, type: string): string | undefined => {
    if (
      !value ||
      !isPublicPlatformLabel(value) ||
      /(?:^|[/.])(?:acct[-_]|sess[-_]|thread[-_]|resp[-_]|file[-_]|asst[-_])/i.test(value) ||
      new RegExp(`^${type}-[a-f0-9]{20}$`, "i").test(value)
    )
      return undefined;
    return value;
  };
  const fineTune = /^(?:ft:([^:]+):[a-f0-9]{20}|fine-tuned\/(.+))$/.exec(dimensions.model ?? "");
  return {
    model: fineTune
      ? `fine-tuned/${label(fineTune[1] ?? fineTune[2], "model") ?? "custom"}`
      : label(dimensions.model, "model"),
    serviceTier: label(dimensions.serviceTier, "tier"),
    apiSource: label(dimensions.apiSource, "api-source"),
  };
}

function activityRow(
  row: RecordValue,
  timestamp: number,
  salt: string,
): PlatformMinuteRow | undefined {
  const dimensions: PlatformDimensions = {
    project: opaqueDimension("project", row.project_id ?? row.project_name ?? row.project, salt),
    user: opaqueDimension("user", row.user_id ?? row.user_name ?? row.user, salt),
    apiKey: opaqueDimension("key", row.api_key_id ?? row.api_key_name ?? row.api_key, salt),
    model: modelLabel(row.model, salt),
    batch:
      typeof row.batch === "boolean"
        ? row.batch
        : row.batch === "true" || row.batch === "false"
          ? row.batch === "true"
          : undefined,
    serviceTier: metricLabel(row.service_tier, salt, "tier"),
    apiSource: metricLabel(row.api_source, salt, "api-source"),
    size: metricLabel(row.size, salt, "size"),
    source: metricLabel(row.source, salt, "source"),
    vectorStore: opaqueDimension("vector-store", row.vector_store_id, salt),
    contextLevel: metricLabel(row.context_level, salt, "context"),
  };
  const metrics: Record<string, number> = {};
  for (const key of METRICS) {
    const value = metricNumber(row[key]);
    if (value !== undefined) metrics[key] = value;
  }
  return Object.keys(metrics).length ? { timestamp, dimensions, metrics } : undefined;
}

function costObservation(row: RecordValue, timestamp: number): CostObservation | undefined {
  const amount = platformRecord(row.amount) ? row.amount : row;
  const value = metricNumber(
    amount.value ?? amount.amount ?? amount.cost ?? row.cost_usd ?? row.usd,
  );
  const rawCurrency =
    amount.currency ??
    row.currency ??
    (row.cost_usd !== undefined || row.usd !== undefined ? "USD" : undefined);
  if (value === undefined || typeof rawCurrency !== "string" || !/^[a-z]{3}$/i.test(rawCurrency))
    return undefined;
  const grouping = [
    row.project_id ?? row.project_name ?? row.project,
    row.user_id ?? row.user_name ?? row.user,
    row.line_item,
    row.api_key_id ?? row.api_key_name ?? row.api_key,
    row.api_source,
  ];
  const group = grouping.some((key) => key !== undefined && key !== null && key !== "")
    ? JSON.stringify(grouping)
    : undefined;
  return { date: utcDate(timestamp), amount: value, currency: rawCurrency.toUpperCase(), group };
}

function rowTimestamp(row: RecordValue): number | undefined {
  return timestampSeconds(
    row.start_time ??
      row.start_timestamp ??
      row.timestamp ??
      row.bucket_start_time ??
      row.date ??
      row.time,
  );
}

export type PlatformPage = {
  activity: PlatformMinuteRow[];
  costs: CostObservation[];
  dates: string[];
  nextPage?: string;
};

export function normalizePlatformPage(
  document: unknown,
  track: PlatformTrack,
  salt: string,
): PlatformPage | undefined {
  const root = platformRecord(document) ? document : undefined;
  const data = Array.isArray(document)
    ? document
    : (root?.data ?? root?.results ?? root?.rows ?? root?.buckets);
  if (!Array.isArray(data)) return undefined;
  const page: PlatformPage = { activity: [], costs: [], dates: [] };
  if (root?.has_more === true || (typeof root?.next_page === "string" && root.next_page.length)) {
    if (
      typeof root.next_page !== "string" ||
      !root.next_page.trim() ||
      root.next_page.length > 4_096
    )
      return undefined;
    page.nextPage = root.next_page;
  }
  for (const entry of data) {
    if (!platformRecord(entry)) return undefined;
    const item = normalizeColumns(entry);
    const timestamp = rowTimestamp(item);
    if (timestamp === undefined) return undefined;
    page.dates.push(utcDate(timestamp));
    const entries = Array.isArray(item.results) ? item.results : [item];
    for (const value of entries) {
      if (!platformRecord(value)) return undefined;
      const row = value === item ? item : normalizeColumns(value);
      if (track === "costs") {
        const cost = costObservation(row, timestamp);
        if (!cost) return undefined;
        page.costs.push(cost);
      } else {
        const activity = activityRow(row, timestamp, salt);
        if (!activity) return undefined;
        page.activity.push(activity);
      }
    }
  }
  return page;
}

export function platformDocumentTrack(document: unknown): PlatformTrack | undefined {
  const root = platformRecord(document) ? document : undefined;
  const data = Array.isArray(document)
    ? document
    : (root?.data ?? root?.results ?? root?.rows ?? root?.buckets);
  const first = Array.isArray(data)
    ? data.find(
        (entry) =>
          platformRecord(entry) && (!Array.isArray(entry.results) || entry.results.length > 0),
      )
    : undefined;
  const result = Array.isArray(first?.results) ? first.results[0] : first;
  const label = root?.usage_type ?? (platformRecord(result) ? result.object : undefined);
  if (
    label === "organization.costs.result" ||
    label === "costs" ||
    (platformRecord(result) &&
      (result.amount !== undefined || result.cost !== undefined || result.cost_usd !== undefined))
  )
    return "costs";
  if (typeof label !== "string") return undefined;
  const name = label.replace(/^organization\.usage\./, "").replace(/\.result$/, "");
  if (name === "file_search_calls") return "file_searches";
  if (name === "web_search_calls") return "web_searches";
  return PLATFORM_CAPABILITIES.find((capability) => capability === name);
}

export function summarizePlatformActivity(
  date: string,
  capability: PlatformCapability,
  rows: PlatformMinuteRow[],
): PlatformActivityRow[] {
  const aggregates = new Map<string, PlatformActivityRow>();
  const minuteKeys = new Set<string>();
  for (const { timestamp, dimensions, metrics } of rows) {
    if (utcDate(timestamp) !== date) continue;
    const key = JSON.stringify([dimensions, platformMetricGroup(metrics)]);
    const minuteKey = JSON.stringify([timestamp, key, metrics]);
    if (minuteKeys.has(minuteKey)) continue;
    minuteKeys.add(minuteKey);
    let aggregate = aggregates.get(key);
    if (!aggregate) {
      aggregate = { date, capability, dimensions, metrics: {} };
      aggregates.set(key, aggregate);
    }
    for (const [metric, value] of Object.entries(metrics)) {
      aggregate.metrics[metric] = (aggregate.metrics[metric] ?? 0) + value;
    }
  }
  return [...aggregates.values()];
}

export function summarizePlatformCosts(rows: CostObservation[]): PlatformCostRow[] {
  const totals = new Map<string, CostObservation>();
  const observations = new Set<string>();
  for (const row of rows) {
    const key = `${row.date} ${row.currency}`;
    const observation = JSON.stringify([key, row.group, row.amount]);
    if (observations.has(observation)) continue;
    observations.add(observation);
    const total = totals.get(key);
    if (!total || (total.group && !row.group)) {
      totals.set(key, { ...row });
    } else if (Boolean(total.group) === Boolean(row.group)) {
      total.amount += row.amount;
    }
  }
  return [...totals.values()].map(({ date, amount, currency }) => ({ date, amount, currency }));
}

const CAPABILITY_NAMES = new Set<string>(PLATFORM_CAPABILITIES);
const METRIC_NAMES = new Set<string>(METRICS);
const OPAQUE_DIMENSIONS = new Set(["project", "user", "apiKey", "vectorStore"]);
const LABEL_DIMENSIONS = new Set([
  "model",
  "serviceTier",
  "apiSource",
  "size",
  "source",
  "contextLevel",
]);
const PLATFORM_SOURCES = new Set(["dashboard", "public", "import"]);
const ISSUE_CODES = new Set([
  "authorization",
  "unsupported",
  "request",
  "response",
  "cache",
  "date",
  "import",
]);

function isPlatformCapability(value: unknown): value is PlatformCapability {
  return typeof value === "string" && CAPABILITY_NAMES.has(value);
}

function hasDayRange(value: RecordValue): value is RecordValue & { from: string; to: string } {
  return validPlatformDay(value.from) && validPlatformDay(value.to) && value.from <= value.to;
}

function hasPlatformTrack(value: RecordValue): boolean {
  return (
    (value.kind === "costs" && value.capability === undefined) ||
    (value.kind === "activity" && isPlatformCapability(value.capability))
  );
}

function isRetrievedAt(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isActivityMeasures(value: RecordValue): boolean {
  return (
    platformRecord(value.dimensions) &&
    platformRecord(value.metrics) &&
    Object.entries(value.dimensions).every(([key, dimension]) => {
      if (dimension === undefined) return true;
      if (key === "batch") return typeof dimension === "boolean";
      if (typeof dimension !== "string") return false;
      if (OPAQUE_DIMENSIONS.has(key)) return /^[a-f0-9]{20}$/.test(dimension);
      return (
        LABEL_DIMENSIONS.has(key) &&
        (isPublicPlatformLabel(dimension) ||
          (key === "model" && /^ft:[A-Za-z0-9._/-]{1,120}:[a-f0-9]{20}$/.test(dimension)))
      );
    }) &&
    Object.keys(value.metrics).length > 0 &&
    Object.entries(value.metrics).every(
      ([key, metric]) =>
        METRIC_NAMES.has(key) && typeof metric === "number" && Number.isFinite(metric),
    )
  );
}

export function isCachedPlatformMinute(value: unknown, date: string): value is PlatformMinuteRow {
  return (
    platformRecord(value) &&
    typeof value.timestamp === "number" &&
    Number.isFinite(value.timestamp) &&
    value.timestamp >= dayStart(date) &&
    value.timestamp < dayStart(date) + DAY_SECONDS &&
    isActivityMeasures(value)
  );
}

export function isPlatformCostRow(value: unknown): value is PlatformCostRow {
  return (
    platformRecord(value) &&
    validPlatformDay(value.date) &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency)
  );
}

export function isPlatformAnalytics(value: unknown): value is PlatformAnalytics {
  if (
    !platformRecord(value) ||
    !hasDayRange(value) ||
    typeof value.available !== "boolean" ||
    (value.status !== "available" && value.status !== "partial" && value.status !== "unavailable")
  )
    return false;
  return (
    (value.scope === undefined ||
      (typeof value.scope === "string" && /^[a-f0-9]{20}$/.test(value.scope))) &&
    (value.credentialLabel === undefined ||
      (typeof value.credentialLabel === "string" &&
        /^[a-z0-9 _().-]{1,120}$/i.test(value.credentialLabel))) &&
    (value.retrievedAt === undefined || isRetrievedAt(value.retrievedAt)) &&
    Array.isArray(value.activity) &&
    value.activity.every(
      (row) =>
        platformRecord(row) &&
        validPlatformDay(row.date) &&
        row.date >= value.from &&
        row.date <= value.to &&
        isPlatformCapability(row.capability) &&
        isActivityMeasures(row),
    ) &&
    Array.isArray(value.costs) &&
    value.costs.every(
      (row) => isPlatformCostRow(row) && row.date >= value.from && row.date <= value.to,
    ) &&
    Array.isArray(value.coverage) &&
    value.coverage.every(
      (row) =>
        platformRecord(row) &&
        hasDayRange(row) &&
        row.from >= value.from &&
        row.to <= value.to &&
        hasPlatformTrack(row) &&
        typeof row.source === "string" &&
        PLATFORM_SOURCES.has(row.source) &&
        isRetrievedAt(row.retrievedAt) &&
        (row.provisional === undefined || row.provisional === true),
    ) &&
    Array.isArray(value.issues) &&
    value.issues.every(
      (row) =>
        platformRecord(row) &&
        hasDayRange(row) &&
        hasPlatformTrack(row) &&
        (row.source === undefined ||
          (typeof row.source === "string" && PLATFORM_SOURCES.has(row.source))) &&
        typeof row.code === "string" &&
        ISSUE_CODES.has(row.code) &&
        typeof row.message === "string",
    )
  );
}
