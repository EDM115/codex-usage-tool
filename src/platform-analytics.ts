import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { ApiProgressUpdate } from "./progress";
import {
  DAY_SECONDS,
  PLATFORM_CAPABILITIES,
  dayStart,
  isCachedPlatformMinute,
  isPlatformCostRow,
  nextDay,
  normalizePlatformPage,
  platformDocumentTrack,
  platformRecord,
  summarizePlatformActivity,
  summarizePlatformCosts,
  utcDate,
  validPlatformDay,
} from "./platform-data";
import type {
  PlatformAnalytics,
  PlatformCapability,
  PlatformCostRow,
  PlatformCoverage,
  PlatformIssue,
  PlatformMinuteRow,
  PlatformPage,
  PlatformSource,
  PlatformSources,
  PlatformTrack,
} from "./platform-data";

export { isPlatformAnalytics, PLATFORM_CAPABILITIES } from "./platform-data";
export type {
  PlatformActivityRow,
  PlatformAnalytics,
  PlatformCapability,
  PlatformCostRow,
  PlatformCoverage,
  PlatformDimensions,
  PlatformIssue,
  PlatformSource,
} from "./platform-data";

type RemoteSource = Exclude<PlatformSource, "import">;
type Window = { from: string; to: string };
type RequestWindow = Window & { track: PlatformTrack };
type IssueDetails = Pick<PlatformIssue, "source" | "code" | "message">;
type DailySlice = {
  date: string;
  track: PlatformTrack;
  source: PlatformSource;
  complete: boolean;
  retrievedAt: string;
  request: Window;
  activity: PlatformMinuteRow[];
  costs: PlatformCostRow[];
};
type ReportSlice = Omit<DailySlice, "activity"> & { activity: PlatformAnalytics["activity"] };
type RequestResult =
  | { slices: DailySlice[] }
  | {
      issue: IssueDetails;
      stop?: "profile" | "kind" | "track";
      fallback?: boolean;
      earliest?: string;
    };
type PlatformFetch = (url: URL, init: RequestInit) => Promise<Response>;

export type PlatformAnalyticsOptions = Window & {
  apiKey: string;
  cacheDir?: string;
  source?: "auto" | RemoteSource;
  activity?: boolean;
  costs?: boolean;
  onRequestProgress?: ApiProgressUpdate;
  onRequestsComplete?: (count: number) => void;
  fetch?: PlatformFetch;
  now?: Date;
};

const ORGANIZATION_URL = "https://api.openai.com/v1";
const CACHE_DIRECTORY = "platform-analytics-v1";
const COSTS_WINDOW_DAYS = 31;
const MAX_ACTIVE_REQUESTS = 4;
const MAX_REQUEST_ATTEMPTS = 3;
const MAX_RESPONSE_PAGES = 100;
const IDENTITY_GROUPS = ["project_id", "user_id", "api_key_id"];
const MODEL_GROUPS = [...IDENTITY_GROUPS, "model"];
const COMPLETIONS_GROUPS = [...MODEL_GROUPS, "batch", "service_tier", "api_source"];
const CAPABILITY_PROFILES: Record<PlatformCapability, { publicPath?: string; groups: string[] }> = {
  completions: { publicPath: "completions", groups: COMPLETIONS_GROUPS },
  decisions: { publicPath: "decisions", groups: COMPLETIONS_GROUPS },
  embeddings: { publicPath: "embeddings", groups: MODEL_GROUPS },
  moderations: { publicPath: "moderations", groups: MODEL_GROUPS },
  images: { publicPath: "images", groups: [...MODEL_GROUPS, "size", "source"] },
  audio_speeches: { publicPath: "audio_speeches", groups: MODEL_GROUPS },
  audio_transcriptions: { publicPath: "audio_transcriptions", groups: MODEL_GROUPS },
  vector_stores: { publicPath: "vector_stores", groups: ["project_id"] },
  code_interpreter_sessions: { publicPath: "code_interpreter_sessions", groups: ["project_id"] },
  hosted_containers: { groups: [] },
  file_searches: {
    publicPath: "file_search_calls",
    groups: [...IDENTITY_GROUPS, "vector_store_id"],
  },
  web_searches: {
    publicPath: "web_search_calls",
    groups: [...MODEL_GROUPS, "context_level", "api_source"],
  },
};

function days(window: Window): string[] {
  const dates: string[] = [];
  for (let date = window.from; date <= window.to; date = nextDay(date)) dates.push(date);
  return dates;
}

function trackDetails(track: PlatformTrack): Pick<PlatformIssue, "kind" | "capability"> {
  return track === "costs" ? { kind: "costs" } : { kind: "activity", capability: track };
}

function addIssue(issues: PlatformIssue[], request: RequestWindow, issue: IssueDetails): void {
  issues.push({ ...trackDetails(request.track), from: request.from, to: request.to, ...issue });
}

function requestURL(
  source: RemoteSource,
  request: RequestWindow,
  now: Date,
  page?: string,
): URL | undefined {
  const costs = request.track === "costs";
  const profile = request.track === "costs" ? undefined : CAPABILITY_PROFILES[request.track];
  if (source === "public" && !costs && !profile?.publicPath) return undefined;
  const route = costs ? "costs" : "usage";
  const path =
    source === "dashboard"
      ? `dashboard/organization/${route}/export`
      : costs
        ? "organization/costs"
        : `organization/usage/${profile?.publicPath}`;
  const url = new URL(`${ORGANIZATION_URL}/${path}`);
  const start = dayStart(request.from);
  const end = dayStart(request.to) + DAY_SECONDS;
  url.searchParams.set("start_time", String(start));
  url.searchParams.set(
    "end_time",
    String(
      source === "public"
        ? Math.min(end, Math.max(start + 1, Math.ceil(now.getTime() / 1_000)))
        : end,
    ),
  );
  url.searchParams.set("bucket_width", costs ? "1d" : "1m");
  if (source === "dashboard") {
    url.searchParams.set("file_format", "json");
    if (!costs) url.searchParams.set("usage_type", request.track);
  } else {
    url.searchParams.set("limit", String(costs ? days(request).length : 1_440));
  }
  for (const group of profile?.groups ?? [])
    url.searchParams.append(source === "dashboard" ? "group_by[]" : "group_by", group);
  if (page) url.searchParams.set("page", page);
  return url;
}

function cachePath(
  cacheDir: string,
  source: RemoteSource,
  track: PlatformTrack,
  date: string,
  complete: boolean,
): string {
  return join(cacheDir, source, track, `${date}${complete ? "" : ".current"}.json.zst`);
}

async function readSlice(
  cacheDir: string,
  source: RemoteSource,
  track: PlatformTrack,
  date: string,
  complete: boolean,
): Promise<DailySlice | undefined> {
  try {
    const bytes = await readFile(cachePath(cacheDir, source, track, date, complete));
    const value: unknown = JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(bytes)));
    if (
      !platformRecord(value) ||
      value.date !== date ||
      value.track !== track ||
      value.source !== source ||
      value.complete !== complete ||
      typeof value.retrievedAt !== "string" ||
      !Number.isFinite(Date.parse(value.retrievedAt))
    )
      return undefined;
    if (
      !platformRecord(value.request) ||
      !validPlatformDay(value.request.from) ||
      !validPlatformDay(value.request.to) ||
      date < value.request.from ||
      date > value.request.to
    )
      return undefined;
    if (!Array.isArray(value.activity) || !Array.isArray(value.costs)) return undefined;
    if (value.activity.some((row) => !isCachedPlatformMinute(row, date))) return undefined;
    if (value.costs.some((row) => !isPlatformCostRow(row) || row.date !== date)) return undefined;
    return value as DailySlice;
  } catch {
    return undefined;
  }
}

async function writeSlice(cacheDir: string, slice: DailySlice): Promise<boolean> {
  if (slice.source === "import") return true;
  const target = cachePath(cacheDir, slice.source, slice.track, slice.date, slice.complete);
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temporary, Bun.zstdCompressSync(JSON.stringify(slice)), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, target);
    if (slice.complete)
      await rm(cachePath(cacheDir, slice.source, slice.track, slice.date, false), {
        force: true,
      }).catch(() => undefined);
    return true;
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    return false;
  }
}

function makeSlices(
  request: RequestWindow,
  source: PlatformSource,
  pages: PlatformPage[],
  retrievedAt: string,
  today: string,
): DailySlice[] {
  const activityByDate = new Map<string, PlatformMinuteRow[]>();
  for (const page of pages) {
    for (const row of page.activity) {
      const date = utcDate(row.timestamp);
      const activity = activityByDate.get(date);
      if (activity) activity.push(row);
      else activityByDate.set(date, [row]);
    }
  }
  const costs = summarizePlatformCosts(pages.flatMap((page) => page.costs));
  return days(request).map((date) => ({
    date,
    track: request.track,
    source,
    complete: date < today,
    retrievedAt,
    request: { from: request.from, to: request.to },
    activity: activityByDate.get(date) ?? [],
    costs: costs.filter((row) => row.date === date),
  }));
}

function forReport(slice: DailySlice): ReportSlice {
  const activity =
    slice.track === "costs"
      ? []
      : summarizePlatformActivity(slice.date, slice.track, slice.activity);
  return { ...slice, activity };
}

function summarizeSlices(
  slices: ReportSlice[],
  range: Window,
  issues: PlatformIssue[],
  scope?: string,
): PlatformAnalytics {
  slices.sort((a, b) => a.track.localeCompare(b.track) || a.date.localeCompare(b.date));
  const coverage: PlatformCoverage[] = [];
  let retrievedAt: string | undefined;
  const activity: PlatformAnalytics["activity"] = [];
  const costs: PlatformCostRow[] = [];
  for (const slice of slices) {
    const { date, track, source } = slice;
    const details = trackDetails(track);
    const preceding = coverage.at(-1);
    const provisional = slice.complete ? undefined : true;
    if (
      preceding?.kind === details.kind &&
      preceding.capability === details.capability &&
      preceding.source === source &&
      preceding.provisional === provisional &&
      nextDay(preceding.to) === date
    ) {
      preceding.to = date;
      if (slice.retrievedAt > preceding.retrievedAt) preceding.retrievedAt = slice.retrievedAt;
    } else {
      coverage.push({
        ...details,
        source,
        from: date,
        to: date,
        retrievedAt: slice.retrievedAt,
        provisional,
      });
    }
    if (!retrievedAt || slice.retrievedAt > retrievedAt) retrievedAt = slice.retrievedAt;
    for (const cost of slice.costs) costs.push(cost);
    for (const row of slice.activity) activity.push(row);
  }
  const availability = coverage.length
    ? issues.some(({ code }) => code !== "cache")
      ? "partial"
      : "available"
    : "unavailable";
  return {
    ...range,
    scope,
    available: Boolean(coverage.length),
    status: availability,
    retrievedAt,
    activity,
    costs,
    coverage,
    issues: combineIssues(issues),
  };
}

function combineIssues(issues: PlatformIssue[]): PlatformIssue[] {
  const groups = new Map<string, PlatformIssue[]>();
  for (const saved of issues) {
    const status = saved.code === "authorization" && /\(HTTP (401|403)\)/.exec(saved.message)?.[1];
    const issue =
      status && (saved.source === "public" || saved.source === "dashboard")
        ? {
            ...saved,
            message: authorizationIssue(saved.source, status === "401" ? 401 : 403).message,
          }
        : saved;
    const key = JSON.stringify([
      issue.kind,
      issue.capability,
      issue.source,
      issue.code,
      issue.message,
    ]);
    const group = groups.get(key);
    if (group) group.push(issue);
    else groups.set(key, [issue]);
  }
  return [...groups.values()].flatMap((group) => {
    const combined: PlatformIssue[] = [];
    for (const issue of group.sort((a, b) => a.from.localeCompare(b.from))) {
      const preceding = combined.at(-1);
      if (preceding && issue.from <= nextDay(preceding.to)) {
        if (issue.to > preceding.to) preceding.to = issue.to;
      } else {
        combined.push({ ...issue });
      }
    }
    return combined;
  });
}

function retryDelay(response: Response | undefined, attempt: number): number {
  const header = response?.headers.get("retry-after");
  const ms =
    header && /^\d+(?:\.\d+)?$/.test(header)
      ? Number(header) * 1_000
      : header
        ? Math.max(Date.parse(header) - Date.now(), 0)
        : NaN;
  return Number.isFinite(ms) ? Math.min(ms, 10_000) : 400 * 2 ** attempt;
}

async function requestResponse(
  url: URL,
  apiKey: string,
  fetcher: PlatformFetch,
  onAttempt: () => void,
): Promise<Response | undefined> {
  let response: Response | undefined;
  for (let attempt = 0; attempt < MAX_REQUEST_ATTEMPTS; attempt += 1) {
    onAttempt();
    try {
      response = await fetcher(url, {
        headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      response = undefined;
    }
    if (response && response.status !== 429 && (response.status < 500 || response.status === 501))
      return response;
    if (attempt + 1 < MAX_REQUEST_ATTEMPTS) {
      await response?.body?.cancel().catch(() => undefined);
      const delay = retryDelay(response, attempt);
      if (delay) await Bun.sleep(delay);
    }
  }
  return response;
}

function authorizationIssue(source: RemoteSource, status: 401 | 403): IssueDetails {
  if (source === "dashboard") {
    return {
      source,
      code: "authorization",
      message: `Dashboard export access was denied (HTTP ${status}). Dashboard exports require a signed-in browser.`,
    };
  }
  const message =
    status === 401
      ? "The public organization API rejected the credential (HTTP 401). Check OPENAI_ADMIN_KEY and any shell value overriding .env."
      : "The public organization API denied access to this data (HTTP 403). Check the Admin API key's permissions.";
  return { source, code: "authorization", message };
}

function requestFailure(
  source: RemoteSource,
  status: number,
): Exclude<RequestResult, { slices: DailySlice[] }> {
  if (status === 401 || status === 403) {
    return {
      issue: authorizationIssue(source, status),
      stop: status === 401 ? "profile" : source === "dashboard" ? "kind" : "track",
      fallback: true,
    };
  }
  if (status === 404 || status === 405 || status === 501) {
    return {
      issue: {
        source,
        code: "unsupported",
        message: `Organization analytics route is unavailable (HTTP ${status}).`,
      },
      stop: source === "dashboard" ? "kind" : "track",
      fallback: true,
    };
  }
  return {
    issue: {
      source,
      code: "request",
      message: status
        ? `Organization analytics request failed (HTTP ${status}).`
        : "Organization analytics request failed to connect.",
    },
    stop: status === 429 ? "profile" : undefined,
  };
}

function publicLookbackIssue(earliest?: string): IssueDetails {
  return {
    source: "public",
    code: "date",
    message: earliest
      ? `The public organization API only serves usage and costs from ${earliest} UTC onward. Import a Platform export for earlier dates.`
      : "The requested dates exceed the public organization API's usage and costs reporting window.",
  };
}

async function invalidRequest(
  source: RemoteSource,
  track: PlatformTrack,
  response: Response,
): Promise<RequestResult> {
  try {
    const body: unknown = await response.json();
    if (platformRecord(body) && platformRecord(body.error)) {
      const { code, param, message } = body.error;
      if (source === "public" && code === "reporting_lookback_exceeded") {
        const reported =
          typeof message === "string"
            ? /earliest supported [a-z ]{0,30}date:\s*(\d{4}-\d{2}-\d{2})\s+(?:UTC\b|\(UTC\))/i.exec(
                message,
              )?.[1]
            : undefined;
        const earliest = validPlatformDay(reported) ? reported : undefined;
        return { issue: publicLookbackIssue(earliest), earliest };
      }
      if (
        track !== "costs" &&
        (code === "invalid_group_by" ||
          code === "unsupported_group_by" ||
          (typeof param === "string" && /^group_by(?:\[.*\]|\.\d+)?$/.test(param)))
      ) {
        return {
          issue: {
            source,
            code: "unsupported",
            message:
              "The analytics route did not support the requested activity groupings (HTTP 400).",
          },
          stop: "track",
          fallback: true,
        };
      }
    }
  } catch {
    // Keep raw upstream error bodies out of the report
  }
  return requestFailure(source, response.status);
}

async function fetchWindow(
  source: RemoteSource,
  request: RequestWindow,
  options: PlatformAnalyticsOptions,
  now: Date,
  salt: string,
  onAttempt: () => void,
): Promise<RequestResult> {
  const pages: PlatformPage[] = [];
  const cursors = new Set<string>();
  let nextPage: string | undefined;
  const requestedAt = options.now ?? new Date();
  const responseIssue = (message: string): RequestResult => ({
    issue: { source, code: "response", message },
    fallback: source === "dashboard",
  });
  do {
    const url = requestURL(source, request, requestedAt, nextPage);
    if (!url)
      return {
        issue: {
          source,
          code: "unsupported",
          message:
            "OpenAI does not document hosted container activity on its public organization usage API.",
        },
        stop: "track",
        fallback: true,
      };
    const response = await requestResponse(
      url,
      options.apiKey,
      options.fetch ?? globalThis.fetch,
      onAttempt,
    );
    if (response?.ok !== true) {
      if (response?.status === 400) return invalidRequest(source, request.track, response);
      await response?.body?.cancel().catch(() => undefined);
      return requestFailure(source, response?.status ?? 0);
    }
    if (source === "dashboard" && response.headers.get("content-type")?.includes("text/html")) {
      await response.body?.cancel().catch(() => undefined);
      return {
        issue: {
          source,
          code: "unsupported",
          message: "The dashboard route returned a web page instead of an analytics export.",
        },
        stop: "kind",
        fallback: true,
      };
    }
    let page: PlatformPage | undefined;
    try {
      page = normalizePlatformPage(await response.json(), request.track, salt);
    } catch {
      return responseIssue("Organization analytics returned invalid JSON.");
    }
    if (!page)
      return responseIssue("Organization analytics returned an unrecognized export structure.");
    pages.push(page);
    nextPage = page.nextPage;
    if (nextPage !== undefined) {
      if (cursors.has(nextPage) || pages.length >= MAX_RESPONSE_PAGES)
        return responseIssue("Organization analytics pagination did not complete.");
      cursors.add(nextPage);
    }
  } while (nextPage !== undefined);
  return {
    slices: makeSlices(
      request,
      source,
      pages,
      (options.now ?? new Date()).toISOString(),
      now.toISOString().slice(0, 10),
    ),
  };
}

function missingWindows(track: PlatformTrack, dates: string[], today: string): RequestWindow[] {
  const requests: RequestWindow[] = [];
  for (const date of dates) {
    const preceding = requests.at(-1);
    if (
      track === "costs" &&
      preceding &&
      date !== today &&
      nextDay(preceding.to) === date &&
      dayStart(date) - dayStart(preceding.from) < COSTS_WINDOW_DAYS * DAY_SECONDS
    ) {
      preceding.to = date;
    } else {
      requests.push({ track, from: date, to: date });
    }
  }
  return requests;
}

export async function loadPlatformAnalytics(
  options: PlatformAnalyticsOptions,
): Promise<PlatformAnalytics> {
  const range = { from: options.from, to: options.to };
  if (!validPlatformDay(range.from) || !validPlatformDay(range.to) || range.from > range.to)
    throw new RangeError("Platform analytics requires an ordered UTC date range (YYYY-MM-DD).");
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const tracks: PlatformTrack[] = [
    ...(options.costs === false ? [] : ["costs" as const]),
    ...(options.activity === false ? [] : PLATFORM_CAPABILITIES),
  ];
  const optionsSource = options.source ?? "auto";
  const sources: RemoteSource[] =
    optionsSource === "auto" ? ["dashboard", "public"] : [optionsSource];
  const fingerprint = createHash("sha256").update(options.apiKey).digest("hex");
  const scope = createHash("sha256")
    .update("codex-usage-tool:platform-scope:v1\0")
    .update(fingerprint)
    .digest("hex")
    .slice(0, 20);
  const cacheDir = options.cacheDir && join(options.cacheDir, CACHE_DIRECTORY, fingerprint);
  const latest = range.to < today ? range.to : today;
  const slices = new Map<string, ReportSlice>();
  const issues: PlatformIssue[] = [];
  const dayKey = (track: PlatformTrack, date: string) => `${track} ${date}`;
  const requestedDays = days({ from: range.from, to: latest });

  const requestGroups = await Promise.all(
    tracks.map(async (track) => {
      const missing: string[] = [];
      for (const date of requestedDays) {
        let found: DailySlice | undefined;
        if (cacheDir) {
          for (const source of sources) {
            found = await readSlice(cacheDir, source, track, date, true);
            if (found) break;
          }
          if (!found) {
            for (const source of sources) {
              found = await readSlice(cacheDir, source, track, date, false);
              if (found) break;
            }
          }
        }
        if (found) slices.set(dayKey(track, date), forReport(found));
        if (!found?.complete || date === today) missing.push(date);
      }
      if (range.to > today) {
        addIssue(
          issues,
          { track, from: range.from > today ? range.from : nextDay(today), to: range.to },
          {
            code: "date",
            message: "Activity and costs are only available through the current UTC day.",
          },
        );
      }
      return missingWindows(track, missing, today);
    }),
  );

  const blocked = new Map<string, RequestResult & { issue: IssueDetails }>();
  function blockKey(
    source: RemoteSource,
    track: PlatformTrack,
    scope: "profile" | "kind" | "track",
  ): string {
    return `${source}:${scope === "profile" ? "*" : scope === "kind" ? trackDetails(track).kind : track}`;
  }
  let earliestPublicDate: string | undefined;
  function publicWindow(request: RequestWindow): RequestWindow | undefined {
    const earliest = earliestPublicDate;
    if (
      !earliest ||
      request.from >= earliest ||
      (request.track !== "costs" && !CAPABILITY_PROFILES[request.track].publicPath)
    )
      return request;
    const to = request.to < earliest ? request.to : utcDate(dayStart(earliest) - DAY_SECONDS);
    addIssue(issues, { ...request, to }, publicLookbackIssue(earliest));
    return request.to < earliest ? undefined : { ...request, from: earliest };
  }
  const active = new Map<RequestWindow, string>();
  let networkAttempts = 0;
  const onAttempt = () => {
    networkAttempts += 1;
  };
  // Count UTC days per track even when one Costs request covers several of them
  const windowSize = ({ from, to }: RequestWindow) => (dayStart(to) - dayStart(from)) / DAY_SECONDS + 1;
  const total = requestedDays.length * tracks.length;
  let completed = total - requestGroups.flat().reduce((count, request) => count + windowSize(request), 0);
  const progress = () => options.onRequestProgress?.(completed, total, [...active.values()]);
  async function syncRequest(request: RequestWindow): Promise<void> {
    active.set(request, `Platform ${request.track}`);
    progress();
    let result: RequestResult | undefined;
    let attempted = request;
    for (const source of sources) {
      const stopped =
        blocked.get(blockKey(source, request.track, "profile")) ??
        blocked.get(blockKey(source, request.track, "kind")) ??
        blocked.get(blockKey(source, request.track, "track"));
      const window = source === "public" && !stopped ? publicWindow(request) : request;
      if (!window) {
        result = undefined;
        break;
      }
      attempted = window;
      result =
        stopped ?? (await fetchWindow(source, attempted, options, now, fingerprint, onAttempt));
      if (!("slices" in result) && result.earliest && result.earliest > attempted.from) {
        if (!earliestPublicDate || result.earliest > earliestPublicDate)
          earliestPublicDate = result.earliest;
        const revised = publicWindow(attempted);
        if (!revised) {
          result = undefined;
          break;
        }
        attempted = revised;
        result = await fetchWindow(source, attempted, options, now, fingerprint, onAttempt);
      }
      if ("slices" in result) break;
      if (result.stop) blocked.set(blockKey(source, request.track, result.stop), result);
      if (!result.fallback) break;
    }
    if (result && "slices" in result) {
      for (const slice of result.slices) {
        slices.set(dayKey(slice.track, slice.date), forReport(slice));
        if (cacheDir && !(await writeSlice(cacheDir, slice))) {
          addIssue(
            issues,
            { ...request, from: slice.date, to: slice.date },
            {
              source: slice.source,
              code: "cache",
              message: "Platform analytics could not save its compressed cache.",
            },
          );
        }
      }
    } else if (result) {
      addIssue(issues, attempted, result.issue);
    }
    active.delete(request);
    completed += windowSize(request);
    progress();
  }

  progress();
  for (const requests of requestGroups) {
    let current = 0;
    await Promise.all(
      Array.from({ length: Math.min(MAX_ACTIVE_REQUESTS, requests.length) }, async () => {
        while (current < requests.length) await syncRequest(requests[current++]);
      }),
    );
  }
  options.onRequestsComplete?.(networkAttempts);
  return summarizeSlices([...slices.values()], range, issues, scope);
}

function exportFilename(path: string): Partial<RequestWindow> {
  const name = basename(path).toLowerCase();
  const match = /^(.*?)_?(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
  const prefix = match?.[1].replace(/_$/, "") ?? name.replace(/\.json$/, "");
  const track = ["cost", "costs", "organization_cost", "organization_costs"].includes(prefix)
    ? "costs"
    : PLATFORM_CAPABILITIES.find(
        (capability) => prefix === capability || prefix === `${capability}_usage`,
      );
  return match && validPlatformDay(match[2]) && validPlatformDay(match[3]) && match[2] <= match[3]
    ? { track, from: match[2], to: match[3] }
    : { track };
}

export function isPlatformExportFilename(path: string): boolean {
  const { track, from, to } = exportFilename(path);
  return track !== undefined && from !== undefined && to !== undefined;
}

export async function loadPlatformExports(
  paths: string[],
  options: { from?: string; to?: string } = {},
): Promise<PlatformAnalytics> {
  const issues: PlatformIssue[] = [];
  const slices = new Map<string, ReportSlice>();
  const retrievedAt = new Date().toISOString();
  const today = retrievedAt.slice(0, 10);
  if (
    (options.from !== undefined && !validPlatformDay(options.from)) ||
    (options.to !== undefined && !validPlatformDay(options.to)) ||
    (options.from && options.to && options.from > options.to)
  ) {
    throw new RangeError("Platform analytics requires an ordered UTC date range (YYYY-MM-DD).");
  }
  for (const path of paths) {
    const filename = exportFilename(path);
    let track = filename.track;
    let range = {
      from: filename.from ?? options.from ?? options.to ?? today,
      to: filename.to ?? options.to ?? options.from ?? today,
    };
    try {
      const document: unknown = JSON.parse(await readFile(path, "utf8"));
      track = platformDocumentTrack(document) ?? track;
      if (!track) throw new Error();
      const page = normalizePlatformPage(document, track, "codex-usage-tool:platform-export:v1");
      if (!page || page.nextPage) throw new Error();
      const dates = page.dates.sort();
      const from = dates[0] ?? filename.from;
      const to = dates.at(-1) ?? filename.to;
      if (!from || !to) throw new Error();
      range = { from, to };
      if (options.from && options.from > range.from) range.from = options.from;
      if (options.to && options.to < range.to) range.to = options.to;
      if (range.from > range.to) continue;
      for (const slice of makeSlices({ ...range, track }, "import", [page], retrievedAt, today))
        slices.set(`${slice.track} ${slice.date}`, forReport(slice));
    } catch {
      addIssue(
        issues,
        { ...range, track: track ?? "completions" },
        {
          source: "import",
          code: "import",
          message:
            "A Platform JSON export could not be read or its type, date range, or structure could not be verified.",
        },
      );
    }
  }
  const imported = [...slices.values()];
  const dates = [...new Set(imported.map((slice) => slice.date))].sort();
  const from = options.from ?? dates[0] ?? options.to ?? today;
  const to = options.to ?? dates.at(-1) ?? options.from ?? today;
  return summarizeSlices(imported, { from, to }, issues);
}

export function mergePlatformAnalytics(
  snapshots: readonly (PlatformAnalytics | undefined)[],
  from?: string | null,
  to?: string | null,
): PlatformAnalytics | undefined {
  const present = snapshots.filter((value): value is PlatformAnalytics => value !== undefined);
  if (!present.length) return undefined;
  const scope = present.find((value) => value.scope)?.scope;
  const compatible = present.filter(
    (value) =>
      value.scope === scope ||
      (value.scope === undefined && value.coverage.every(({ source }) => source === "import")),
  );
  const starts = compatible.map((value) => value.from).sort();
  const ends = compatible.map((value) => value.to).sort();
  const range = { from: from ?? starts[0], to: to ?? ends.at(-1)! };
  if (range.from > range.to) return undefined;

  const winners = new Map<string, ReportSlice & { snapshot: number }>();
  const key = (track: PlatformTrack, date: string) => `${track} ${date}`;
  const clip = (window: Window): Window => ({
    from: window.from > range.from ? window.from : range.from,
    to: window.to < range.to ? window.to : range.to,
  });
  compatible.forEach((value, snapshot) => {
    for (const coverage of value.coverage) {
      const { source, retrievedAt } = coverage;
      const window = clip(coverage);
      const track = coverage.capability ?? "costs";
      const complete = !coverage.provisional;
      for (const date of days(window)) {
        const day = key(track, date);
        const current = winners.get(day);
        if (current) {
          if (current.complete && !complete) continue;
          if (current.complete === complete) {
            if (source === "import" && current.source !== "import") continue;
            if (
              (source === "import") === (current.source === "import") &&
              Date.parse(current.retrievedAt) >= Date.parse(retrievedAt)
            )
              continue;
          }
        }
        winners.set(day, {
          snapshot,
          date,
          track,
          source,
          complete,
          retrievedAt,
          request: window,
          activity: [],
          costs: [],
        });
      }
    }
  });

  const issues: PlatformIssue[] = [];
  compatible.forEach((value, snapshot) => {
    for (const row of value.activity) {
      const winner = winners.get(key(row.capability, row.date));
      if (winner?.snapshot === snapshot) winner.activity.push(row);
    }
    for (const row of value.costs) {
      const winner = winners.get(key("costs", row.date));
      if (winner?.snapshot === snapshot) winner.costs.push(row);
    }
    for (const issue of value.issues) {
      for (const date of days(clip(issue))) {
        const winner = winners.get(key(issue.capability ?? "costs", date));
        if (!winner?.complete || winner.snapshot >= snapshot)
          issues.push({ ...issue, from: date, to: date });
      }
    }
  });

  const credentials = compatible.find(
    (value) => value.scope === scope && value.credentialLabel,
  )?.credentialLabel;
  const merged = summarizeSlices([...winners.values()], range, issues, scope);
  return credentials ? { ...merged, credentialLabel: credentials } : merged;
}

export function mergePlatformSources(
  snapshots: readonly (PlatformAnalytics | undefined)[],
  from?: string | null,
  to?: string | null,
): PlatformSources {
  const scopes = new Set(
    snapshots.flatMap((snapshot) => (snapshot?.scope ? [snapshot.scope] : [])),
  );
  const soleScope = scopes.size === 1 ? [...scopes][0] : undefined;
  const groups = new Map<string | undefined, PlatformAnalytics[]>();
  for (const snapshot of snapshots) {
    if (!snapshot) continue;
    const key =
      snapshot.scope ??
      (snapshot.coverage.every(({ source }) => source === "import") ? soleScope : undefined);
    const group = groups.get(key) ?? [];
    group.push(snapshot);
    groups.set(key, group);
  }
  const merged = [...groups.values()].flatMap(
    (snapshots) => mergePlatformAnalytics(snapshots, from, to) ?? [],
  );
  const usable = merged.findIndex(
    (source) => source.activity.length > 0 || source.costs.length > 0,
  );
  const firstCovered = usable < 0 ? merged.findIndex((source) => source.available) : usable;
  const [platform] = merged.splice(Math.max(0, firstCovered), 1);
  return { platform, platformSources: merged.length ? merged : undefined };
}
