import { createHash } from "node:crypto";

import {
  headroomAuditFacts,
  materializeAuditFact,
  mergeAuditFacts,
  threadAuditIdentity,
  turnAuditFact,
  type AuditFact,
  type DelegationEdge,
} from "../src/local-audit";
import {
  dayStart,
  normalizePlatformPage,
  PLATFORM_CAPABILITIES,
  summarizePlatformActivity,
  summarizePlatformCosts,
  utcDate,
  type PlatformAnalytics,
  type PlatformTrack,
} from "../src/platform-data";
import type {
  CodexHome,
  CreditBalanceObservation,
  ExternalCreditBalance,
  TimingSample,
  TokenBreakdown,
  TokenEvent,
  UsageDataset,
} from "../src/types";

export function demoHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function variation(index: number, salt: number): number {
  return ((Math.imul(index + salt, 1_103_515_245) >>> 12) % 1_009) / 1_009;
}

export function buildDemoWallets(generatedAt: string): {
  codex: CreditBalanceObservation[];
  external: ExternalCreditBalance[];
} {
  const balances = (
    firstDay: string,
    initial: number,
    replenishment: number,
    dailySpend: number,
    salt: number,
  ) => {
    const points: CreditBalanceObservation[] = [];
    let balance = initial;
    for (
      let seconds = dayStart(firstDay), index = 0;
      seconds <= dayStart(generatedAt.slice(0, 10));
      seconds += 86_400, index++
    ) {
      const observedAt = `${utcDate(seconds)}T20:45:00.000Z`;
      if (new Date(observedAt).getUTCDay() % 6)
        balance -= dailySpend * (0.65 + variation(index, salt));
      if (balance < replenishment * 0.18) balance += replenishment;
      if (index % 3 === 0 || utcDate(seconds) === generatedAt.slice(0, 10))
        points.push({ observedAt, balance: Math.round(balance * 100) / 100 });
    }
    return points;
  };
  const codex = balances("2026-03-16", 320, 250, 9.3, 5);
  const external: ExternalCreditBalance[] = [
    ...balances("2026-02-01", 100, 100, 3.8, 24).map((row): ExternalCreditBalance => ({
      ...row,
      wallet: "api-platform",
      label: "Demo studio",
    })),
    ...balances("2026-08-21", 150, 100, 2.45, 37).map((row): ExternalCreditBalance => ({
      ...row,
      wallet: "daybreak",
      label: "Demo security team",
    })),
  ];
  return { codex, external: external.sort((a, b) => a.observedAt.localeCompare(b.observedAt)) };
}

function tokenPortion(breakdown: TokenBreakdown, share: number): [TokenBreakdown, TokenBreakdown] {
  const { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens } = breakdown;
  const childInput = Math.round(inputTokens * share);
  const childOutput = Math.round(outputTokens * share);
  const childCached = Math.round(cachedInputTokens * share);
  const childReasoning = Math.round(reasoningOutputTokens * share);
  return [
    {
      totalTokens: breakdown.totalTokens - childInput - childOutput,
      inputTokens: inputTokens - childInput,
      outputTokens: outputTokens - childOutput,
      cachedInputTokens: cachedInputTokens - childCached,
      reasoningOutputTokens: reasoningOutputTokens - childReasoning,
    },
    {
      totalTokens: childInput + childOutput,
      inputTokens: childInput,
      outputTokens: childOutput,
      cachedInputTokens: childCached,
      reasoningOutputTokens: childReasoning,
    },
  ];
}

const ROOT_TITLES = [
  "Ship the sample product dashboard",
  "Compare two demo API designs",
  "Improve search relevance",
  "Trace a failing build",
  "Validate the invoice import",
  "Untitled chat",
  "Review the release notes",
  "Triage customer feedback",
  "Plan the data migration",
  "Improve keyboard navigation",
  "Write onboarding examples",
];
const CHILD_TITLES = [
  "Verify data edge cases",
  "Review the integration",
  "Compare implementation options",
];

function daybreakSample(
  date: string,
  index: number,
): Pick<TokenEvent, "model" | "cyberAccessProgram" | "serviceTier"> | undefined {
  if (date < "2026-08-21" || index % 8 !== 0) return undefined;
  const blue = Math.floor(index / 8) % 3 !== 0;
  if (!blue && date >= "2026-10-28" && date < "2026-11-05") return undefined;
  return {
    model: blue
      ? date < "2026-10-28"
        ? "gpt-daybreak-blue-latest"
        : "gpt-5.6-sol"
      : date < "2026-10-28"
        ? "gpt-daybreak-red-latest"
        : "gpt-6-cyber",
    cyberAccessProgram: blue ? "daybreak_blue" : "daybreak_red",
    serviceTier: "default",
  };
}

export function buildDemoAudit(
  daily: TokenEvent[],
  homes: CodexHome[],
  timezone: string,
): Pick<UsageDataset["local"], "threads" | "timingSamples" | "auditFacts" | "delegationEdges"> & {
  events: TokenEvent[];
} {
  const events: TokenEvent[] = [];
  const auditFacts: AuditFact[] = [];
  const timingSamples: TimingSample[] = [];
  const delegation = new Map<string, DelegationEdge>();
  const sessions = new Map<string, UsageDataset["local"]["threads"][number]>();
  const recordSession = (event: TokenEvent, title: string, parentThreadId?: string) => {
    const { threadId, timestamp, homeLabel, homePath } = event;
    const thread = sessions.get(threadId) ?? {
      threadId,
      title,
      createdAt: timestamp,
      updatedAt: timestamp,
      homePath,
      homeLabel,
      archived: false,
    };
    thread.updatedAt = timestamp;
    if (parentThreadId) {
      thread.parentThreadId = parentThreadId;
      delegation.set(threadId, { parentThreadId, childThreadId: threadId });
    }
    sessions.set(threadId, thread);
    events.push(event);
  };

  const [{ date: firstDate }] = daily;
  const lastDate = daily.at(-1)!.date;
  for (const [index, root] of daily.entries()) {
    const laterThanLastMonth = dayStart(lastDate) - dayStart(root.date) < 33 * 86_400;
    const start = Date.parse(root.timestamp);
    const specialist = daybreakSample(root.date, index);
    const slot = Math.floor(index / homes.length) % 6;
    let sessionEvents = [root];
    if (specialist || (slot !== 0 && (index % 4 !== 1 || laterThanLastMonth))) {
      const childSlot = slot < 3 ? 1 : slot < 5 ? 2 : 3;
      const childId = `${root.threadId}-worker-${childSlot}`;
      const parentId = childSlot === 3 ? `${root.threadId}-worker-1` : root.threadId;
      const [rootTokens, childTokens] = tokenPortion(
        root.breakdown,
        0.11 + 0.24 * variation(index, 71),
      );
      const primary = { ...root, breakdown: rootTokens };
      const worker: TokenEvent = {
        ...root,
        ...specialist,
        eventId: `${root.eventId}-worker`,
        threadId: childId,
        timestamp: new Date(
          start + (new Date(start).getUTCHours() >= 18 ? 33 : 103) * 60_000,
        ).toISOString(),
        serviceTierInferred: specialist ? false : root.serviceTierInferred,
        serviceTierAttribution: specialist ? "observed" : root.serviceTierAttribution,
        modelAttribution: specialist ? "observed" : root.modelAttribution,
        breakdown: childTokens,
      };
      recordSession(primary, ROOT_TITLES[Math.floor(index / 6) % ROOT_TITLES.length]);
      recordSession(worker, CHILD_TITLES[childSlot - 1], parentId);
      sessionEvents = [primary, worker];
    } else {
      recordSession(root, ROOT_TITLES[Math.floor(index / 6) % ROOT_TITLES.length]);
    }

    for (const [workerIndex, event] of sessionEvents.entries()) {
      if (!laterThanLastMonth && !specialist && index % 3 === 1) continue;
      const seed = index * 3 + workerIndex;
      const measured = Boolean(workerIndex && specialist) || seed % 11 !== 2;
      const outcome = seed % 17 === 0 ? "failed" : seed % 13 === 0 ? "interrupted" : "completed";
      const startMs = Date.parse(event.timestamp);
      const effort = event.reasoningEffort ?? "medium";
      const fastFactor =
        event.serviceTier === "ultrafast" ? 0.46 : event.serviceTier === "priority" ? 0.71 : 1;
      const effortSeconds = { low: 10, medium: 21, high: 48, xhigh: 117 }[effort] ?? 21;
      const durationMs = Math.round(
        (effortSeconds + 56 * variation(seed, 17)) * 1_000 * fastFactor,
      );
      const timeToFirstTokenMs = Math.round((530 + 4_800 * variation(seed, 29)) * fastFactor);
      const endMs = startMs + durationMs;
      const turnId = `${event.eventId}-turn`;
      auditFacts.push(
        turnAuditFact(event.threadId, turnId, endMs, outcome, {
          durationMs: measured ? durationMs : undefined,
          timeToFirstTokenMs:
            measured && outcome !== "failed" && seed % 9 !== 2 ? timeToFirstTokenMs : undefined,
          model: event.model,
          effort: event.reasoningEffort,
          serviceTier: event.serviceTier,
          cyberAccessProgram: event.cyberAccessProgram,
        })!,
      );

      const timedMessages =
        event.date >= "2026-05-01" && outcome === "completed"
          ? seed % 7 === 0
            ? 0
            : seed % 5 === 0
              ? 2
              : 1
          : 0;
      if (outcome === "completed" && event.date >= "2026-03-01") {
        const coverage = threadAuditIdentity(
          "assistant-message-coverage",
          event.threadId,
          endMs,
          event.date,
          event.model,
        )!;
        auditFacts.push({
          ...coverage,
          kind: "assistant-message-coverage",
          recordedItems: 2 + (seed % 4),
          measuredItems: timedMessages,
          model: event.model,
        });
      }

      let outputTokens = 0;
      let messageEnd = endMs - 750;
      for (let message = 0; message < timedMessages; message++) {
        const tokens = 120 + Math.round(680 * variation(seed + message, 93));
        const messageDuration = Math.min(
          Math.floor(((durationMs - timeToFirstTokenMs) * 0.66) / timedMessages),
          Math.round((tokens / (34 + 53 * variation(seed + message, 51))) * 1_000 * fastFactor),
        );
        outputTokens += tokens;
        timingSamples.push({
          id: demoHash(`demo-message:${turnId}:${message}`),
          kind: "assistant-message",
          observedAt: new Date(messageEnd).toISOString(),
          date: event.date,
          outputTokens: tokens,
          durationMs: messageDuration,
        });
        messageEnd -= messageDuration + 400;
      }
      if (measured && outcome === "completed" && seed % 8 !== 4) {
        timingSamples.push({
          id: demoHash(`demo-rate:${turnId}`),
          kind: "turn",
          observedAt: new Date(endMs).toISOString(),
          date: event.date,
          outputTokens: outputTokens + 180 + Math.round(740 * variation(seed, 69)),
          durationMs,
          timeToFirstTokenMs: seed % 9 === 2 ? undefined : timeToFirstTokenMs,
        });
      }

      if (seed % 5 !== 4) {
        const tools = [
          "command_execution",
          "file_change",
          "mcp__demo_docs__search",
          "web_search",
          "collab_agent_tool_call",
        ];
        for (let call = 0; call < (seed % 3 === 0 ? 2 : 1); call++) {
          const startedAtMs = startMs + Math.round(durationMs * (0.14 + call * 0.19));
          const completedAtMs =
            startedAtMs + Math.round(durationMs * (0.1 + 0.24 * variation(seed + call, 12)));
          const tool = tools[(seed + call * 3) % tools.length];
          const result =
            (seed + call) % 17 === 0 ? "unknown" : (seed + call) % 12 === 0 ? "failure" : "success";
          const base = threadAuditIdentity("tool", event.threadId, completedAtMs, turnId, call)!;
          auditFacts.push({
            ...base,
            kind: "tool",
            turnId,
            tool,
            outcome: result,
            startedAtMs: seed % 13 === 2 ? undefined : startedAtMs,
            completedAtMs: result === "unknown" ? undefined : completedAtMs,
          });
        }
      }

      const windowTokens = event.modelContextWindow ?? 400_000;
      const pressure =
        seed % 27 === 0 ? 1.03 : seed % 29 === 0 ? 1 : 0.07 + 0.92 * variation(seed, 42);
      const context = threadAuditIdentity("context", event.threadId, startMs, turnId)!;
      auditFacts.push({
        ...context,
        kind: "context",
        inputTokens: Math.round(windowTokens * pressure),
        windowTokens,
      });
      if (pressure >= 0.87 && seed % 3 !== 1) {
        const compaction = threadAuditIdentity(
          "compaction",
          event.threadId,
          startMs + Math.round(durationMs * 0.6),
          turnId,
        )!;
        auditFacts.push({ ...compaction, kind: "compaction" });
      }
    }

    if (laterThanLastMonth || index % 9 === 0) {
      const homeId = demoHash(`demo-home:${root.homePath}`);
      const weekday = (new Date(start).getUTCDay() + 6) % 7;
      for (const offset of [0, 55]) {
        const resetsAt = Math.floor(start / 1_000) + 2 * 3_600;
        auditFacts.push(
          ...headroomAuditFacts(
            {
              limit_id: "codex",
              primary: {
                window_minutes: 300,
                resets_at: resetsAt,
                used_percent: Math.round(12 + offset * 0.35 + variation(index, 82) * 63),
              },
              secondary: {
                window_minutes: 10_080,
                resets_at: dayStart(root.date) + (7 - weekday) * 86_400,
                used_percent: Math.round(
                  10 + weekday * 10 + offset * 0.1 + variation(index, 22) * 13,
                ),
              },
            },
            start + offset * 60_000,
            { homeId, homeLabel: root.homeLabel },
          ),
        );
      }
    }
  }
  return {
    events,
    threads: [...sessions.values()],
    delegationEdges: [...delegation.values()],
    auditFacts: mergeAuditFacts(
      auditFacts.map((fact) => materializeAuditFact(fact, timezone)),
      firstDate,
      lastDate,
    ),
    timingSamples: timingSamples.sort((a, b) => a.observedAt.localeCompare(b.observedAt)),
  };
}

type ExportRow = Record<string, string | number | boolean>;

function platformCompletion(
  model: string,
  tier: string,
  source: string,
  project: string,
  requests: number,
  inputPerRequest: number,
  hitRate: number,
  seed: number,
  writes30m = 0,
  writes12h = 0,
): ExportRow {
  const input = requests * inputPerRequest;
  const cached = Math.round(input * hitRate);
  const output = requests * (142 + Math.round(200 * variation(seed, 8)));
  const shortWrites = Math.round(input * writes30m);
  const longWrites = Math.round(input * writes12h);
  return {
    model,
    service_tier: tier,
    api_source: source,
    batch: tier === "batch",
    project_name: project,
    num_model_requests: requests,
    input_tokens: input,
    input_cached_tokens: cached,
    input_uncached_tokens: input - cached - shortWrites - longWrites,
    ...(shortWrites ? { input_cache_write_30m_tokens: shortWrites } : {}),
    ...(longWrites ? { input_cache_write_12h_tokens: longWrites } : {}),
    output_tokens: output,
    output_reasoning_tokens: Math.round(output * (0.25 + 0.44 * variation(seed, 74))),
  };
}

export function buildDemoPlatform(dates: string[], retrievedAt: string): PlatformAnalytics {
  const activity: PlatformAnalytics["activity"] = [];
  const coverage: PlatformAnalytics["coverage"] = [];
  const exports = new Map<PlatformTrack, Array<{ date: string; results: ExportRow[] }>>();
  const add = (track: PlatformTrack, date: string, ...results: ExportRow[]) => {
    const rows = exports.get(track) ?? [];
    rows.push({ date, results });
    exports.set(track, rows);
  };

  for (const [index, date] of dates.entries()) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const isWeekend = weekday === 6 || weekday === 0;
    const scale = (0.53 + 0.95 * variation(index, 23)) * (isWeekend ? 0.42 : 1);
    const completions = Math.max(12, Math.round((165 + 2.4 * index) * scale));
    const seasonalLoad = date >= "2026-11-18" && date <= "2026-11-27" ? 1.5 : 1;
    const helpdeskCount = Math.round(completions * seasonalLoad);
    const mini = date >= "2026-03-17" ? "gpt-5.4-mini" : "gpt-5-mini";
    const helpdesk = platformCompletion(
      mini,
      "default",
      "responses",
      "Demo support",
      helpdeskCount,
      1_850 + 3 * index,
      index % 23 === 0 ? 0 : 0.22 + 0.47 * variation(index, 4),
      index,
    );
    const completionRows = [helpdesk];
    let invoiced = helpdeskCount * (0.0014 + index * 0.0000028);
    if (weekday !== 0) {
      const count = Math.max(7, Math.round(completions * (0.11 + 0.29 * variation(index, 97))));
      completionRows.push(
        platformCompletion(
          "chat-latest",
          "default",
          "chat_completions",
          "Demo authoring",
          count,
          4_800,
          0.27 + 0.32 * variation(index, 49),
          index + 10,
        ),
      );
      invoiced += count * 0.026;
    }
    if (weekday === 1 || weekday === 4) {
      const count = Math.round(completions * (0.7 + 0.8 * variation(index, 81)));
      const tier = weekday === 1 ? "batch" : "flex";
      const model = date < "2026-07-09" ? mini : "gpt-5.6-sol";
      completionRows.push(
        platformCompletion(
          model,
          tier,
          tier === "batch" ? "batch" : "responses",
          "Demo catalogue",
          count,
          2_250 + index,
          0.17 + 0.39 * variation(index, 9),
          index + 20,
          date >= "2026-07-09" ? 0.08 : 0,
        ),
      );
      invoiced += count * (date < "2026-07-09" ? 0.0018 : 0.0065);
    }
    if (date >= "2026-09-01" && weekday === 3) {
      const count = Math.round(completions * (0.08 + 0.15 * variation(index, 46)));
      completionRows.push(
        platformCompletion(
          mini,
          "data-sharing-incentive-tier",
          "responses",
          "Demo evaluation",
          count,
          3_120,
          0.1 + 0.14 * variation(index, 4),
          index + 29,
        ),
      );
    }
    if (date >= "2026-07-09" && (weekday === 2 || weekday === 5 || weekday === 1)) {
      const model =
        date >= "2026-11-17" && weekday !== 1
          ? "gpt-6.2-sol"
          : date >= "2026-09-29"
            ? "gpt-6.1-sol"
            : "gpt-5.6-sol";
      const tier = date >= "2026-10-08" && weekday === 1 ? "ultrafast" : "priority";
      const count = Math.max(
        4,
        Math.round(completions * (tier === "ultrafast" ? 0.055 : 0.17) * seasonalLoad),
      );
      completionRows.push(
        platformCompletion(
          model,
          tier,
          index % 10 === 0 ? "unlabeled" : "responses",
          "Demo production",
          count,
          7_000 + 35 * index,
          0.43 + 0.26 * variation(index, 92),
          index + 30,
          0.09,
          date >= "2026-10-20" && tier !== "ultrafast" ? 0.04 : 0,
        ),
      );
      invoiced += count * (tier === "ultrafast" ? 0.155 : 0.075);
    }
    add("completions", date, ...completionRows);

    if (date >= "2026-09-22" && weekday >= 1 && weekday <= 5) {
      const count = Math.round(completions * (0.7 + 0.9 * variation(index, 51)));
      add(
        "decisions",
        date,
        platformCompletion(
          "gpt-6-luna",
          "default",
          "responses",
          "Demo routing",
          count,
          970 + index,
          0.13 + 0.31 * variation(index, 58),
          index + 40,
          0.04,
          date >= "2026-10-20" ? 0.015 : 0,
        ),
      );
      invoiced += count * 0.0007;
    }

    if (!isWeekend) {
      const embedding = Math.round(completions * (0.4 + 0.9 * variation(index, 66)));
      const moderation = Math.round(helpdeskCount * 0.8);
      add("embeddings", date, {
        model: "text-embedding-3-small",
        num_model_requests: embedding,
        input_tokens: embedding * (690 + 6 * index),
      });
      if (weekday === 3)
        add("embeddings", date, {
          model: "text-embedding-3-large",
          num_model_requests: Math.round(embedding / 5),
          input_tokens: embedding * 940,
        });
      add("moderations", date, {
        model: "omni-moderation-latest",
        num_model_requests: moderation,
        input_tokens: moderation * (124 + (index % 94)),
      });
      const fileCalls = Math.round(helpdeskCount * (0.2 + 0.1 * variation(index, 38)));
      const webCalls = Math.round(completions * (0.08 + 0.1 * variation(index, 61)));
      add("file_searches", date, { num_requests: fileCalls });
      add("web_searches", date, {
        num_requests: webCalls,
        num_model_requests: Math.round(webCalls * 0.72),
        context_level: weekday === 1 ? "high" : "medium",
      });
      invoiced += fileCalls * 0.0025 + webCalls * 0.01 + embedding * 0.00007;
    }

    if (weekday === 2 || weekday === 4 || weekday === 6) {
      const pictureCount = Math.round((8 + index * 0.15) * scale);
      const model =
        date >= "2026-11-04"
          ? weekday === 4
            ? "gpt-image-2.6-sunburst"
            : "gpt-image-2.6-flare"
          : date >= "2026-09-08"
            ? weekday === 4
              ? "gpt-image-2.5-sunburst"
              : "gpt-image-2.5-flare"
            : date >= "2026-04-21"
              ? "gpt-image-2"
              : "gpt-image-1.5";
      const imageRequests = Math.max(1, Math.round(pictureCount * 0.88));
      add("images", date, {
        model,
        size: weekday === 4 ? "1536x1024" : "1024x1024",
        images: pictureCount,
        num_model_requests: imageRequests,
        input_tokens: imageRequests * 400,
        input_cached_tokens: imageRequests * 126,
        output_tokens: pictureCount * (weekday === 4 ? 1_740 : 930),
        output_image_tokens: pictureCount * (weekday === 4 ? 1_740 : 930),
      });
      invoiced += pictureCount * (weekday === 4 ? 0.072 : 0.039);
    }

    if (weekday === 1 || weekday === 3 || weekday === 5) {
      const characters = Math.round((9_000 + 116 * index) * (0.4 + variation(index, 40)));
      const model = weekday === 5 ? "gpt-4o-mini-tts" : "tts-1";
      add("audio_speeches", date, {
        model,
        characters,
        num_model_requests: Math.ceil(characters / 1_700),
      });
      invoiced += (characters / 1_000_000) * (weekday === 5 ? 20 : 15);
    }
    if (weekday !== 0 && weekday !== 4) {
      const seconds = Math.round((680 + 17 * index) * scale);
      add("audio_transcriptions", date, {
        model: weekday === 5 ? "whisper-1" : "gpt-4o-mini-transcribe",
        seconds,
        num_model_requests: Math.ceil(seconds / 140),
      });
      invoiced += (seconds / 60) * (weekday === 5 ? 0.006 : 0.003);
    }

    const corpusSize = Math.round(
      (340_000_000 + 1_590_000 * index) * (0.98 + 0.04 * variation(index, 80)),
    );
    add("vector_stores", date, { usage_bytes: corpusSize, vector_store_id: "Demo handbook" });
    if (date >= "2026-06-02" && !isWeekend) {
      const containers = Math.ceil((2 + index * 0.021) * scale);
      const duration = Math.round(containers * (160 + 550 * variation(index, 71)));
      add("hosted_containers", date, {
        num_containers: containers,
        num_container_requests: containers * (2 + (index % 5)),
        duration_seconds: duration,
      });
      invoiced += containers * 0.036 + (duration / 3_600) * 0.06;
    }
    if (weekday === 3 || weekday === 5) {
      const sessions = Math.ceil((2 + index * 0.018) * scale);
      add("code_interpreter_sessions", date, { num_sessions: sessions });
      invoiced += sessions * 0.03;
    }

    // The sample invoice has its own rounding and adjustment, just as a billed export would
    const adjustment = date === "2026-11-14" ? -8.65 : 0;
    const amount =
      Math.round((invoiced * (0.96 + 0.085 * variation(index, 66)) + adjustment) * 10_000) / 10_000;
    add("costs", date, { currency: "usd", cost: amount });
  }

  const from = dates[0];
  const to = dates.at(-1)!;
  let costs: PlatformAnalytics["costs"] = [];
  for (const track of [...PLATFORM_CAPABILITIES, "costs"] as const) {
    const source = exports.get(track);
    const page = normalizePlatformPage(source, track, "codex-usage-tool:demo:platform:v1");
    if (!source?.length || !page) throw new Error(`Invalid synthetic Platform export for ${track}`);
    const start =
      track === "decisions" ? "2026-09-22" : track === "hosted_containers" ? "2026-06-02" : from;
    if (track === "costs") {
      costs = summarizePlatformCosts(page.costs);
      coverage.push({ kind: "costs", source: "import", from: start, to, retrievedAt });
    } else {
      const byDay = new Map<string, typeof page.activity>();
      for (const row of page.activity) {
        const date = utcDate(row.timestamp);
        const rows = byDay.get(date) ?? [];
        rows.push(row);
        byDay.set(date, rows);
      }
      for (const [date, rows] of byDay)
        activity.push(...summarizePlatformActivity(date, track, rows));
      coverage.push({
        kind: "activity",
        capability: track,
        source: "import",
        from: start,
        to,
        retrievedAt,
      });
    }
  }
  return {
    from,
    to,
    available: true,
    status: "available",
    retrievedAt,
    activity: activity.sort(
      (a, b) => a.date.localeCompare(b.date) || a.capability.localeCompare(b.capability),
    ),
    costs,
    coverage,
    issues: [],
  };
}
