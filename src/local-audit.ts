import { createHash } from "node:crypto";
import type { CyberAccessProgram } from "./types";
import { resolve } from "node:path";

import type { CodexHome } from "./types";
import { observationTime } from "./observations";
import { clampDate, dateKey } from "./util";

type AuditIdentity = { id: string; observedAt: string; date: string };
type ThreadAuditIdentity = AuditIdentity & { threadId: string };

export type AuditFact =
  | (ThreadAuditIdentity & {
      kind: "turn";
      turnId: string;
      outcome: "completed" | "failed" | "interrupted";
      durationMs?: number;
      timeToFirstTokenMs?: number;
      model?: string;
      effort?: string;
      serviceTier?: string;
      cyberAccessProgram?: CyberAccessProgram;
    })
  | (ThreadAuditIdentity & {
      kind: "tool";
      turnId: string;
      tool: string;
      outcome: "success" | "failure" | "unknown";
      startedAtMs?: number;
      completedAtMs?: number;
    })
  | (ThreadAuditIdentity & { kind: "context"; inputTokens: number; windowTokens: number })
  | (ThreadAuditIdentity & { kind: "compaction" })
  | (ThreadAuditIdentity & {
      kind: "assistant-message-coverage";
      recordedItems: number;
      measuredItems: number;
      model?: string;
    })
  | (AuditIdentity & {
      kind: "headroom";
      threadId?: string;
      homeId: string;
      homeLabel: string;
      limitId?: string;
      windowMinutes: number;
      resetsAt: number;
      usedPercent: number;
    });

export type DelegationEdge = { parentThreadId: string; childThreadId: string };

export function auditRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function auditIdentifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value)
    ? value
    : undefined;
}

export function auditNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function auditTimestampMs(value: unknown): number | undefined {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > 253_402_300_799_999
  )
    return undefined;
  return value;
}

function auditId(...key: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

function identity(timestamp: number, ...key: unknown[]): AuditIdentity {
  const observedAt = new Date(timestamp).toISOString();
  return { id: auditId(...key), observedAt, date: observedAt.slice(0, 10) };
}

export function threadAuditIdentity(
  kind: Exclude<AuditFact["kind"], "headroom">,
  threadId: unknown,
  timestamp: unknown,
  ...key: unknown[]
): ThreadAuditIdentity | undefined {
  const safeThreadId = auditIdentifier(threadId);
  const timestampMs = auditTimestampMs(timestamp);
  if (safeThreadId === undefined || timestampMs === undefined) return undefined;
  return { ...identity(timestampMs, kind, safeThreadId, ...key), threadId: safeThreadId };
}

export function auditCyberAccessProgram(value: unknown): CyberAccessProgram | undefined {
  return value === "standard" || value === "daybreak_blue" || value === "daybreak_red"
    ? value
    : undefined;
}

export function turnAuditFact(
  threadId: unknown,
  turnId: unknown,
  timestamp: unknown,
  outcome: Extract<AuditFact, { kind: "turn" }>["outcome"],
  details: {
    durationMs?: unknown;
    timeToFirstTokenMs?: unknown;
    model?: unknown;
    effort?: unknown;
    serviceTier?: unknown;
    cyberAccessProgram?: unknown;
  },
): Extract<AuditFact, { kind: "turn" }> | undefined {
  const safeTurnId = auditIdentifier(turnId);
  if (!safeTurnId) return undefined;
  const base = threadAuditIdentity("turn", threadId, timestamp, safeTurnId);
  if (!base) return undefined;
  const durationMs = auditNonNegativeInteger(details.durationMs);
  const ttft = auditNonNegativeInteger(details.timeToFirstTokenMs);
  return {
    ...base,
    kind: "turn",
    turnId: safeTurnId,
    outcome,
    durationMs,
    timeToFirstTokenMs:
      ttft !== undefined && (durationMs === undefined || ttft <= durationMs) ? ttft : undefined,
    model: auditIdentifier(details.model),
    effort: auditIdentifier(details.effort),
    serviceTier: auditIdentifier(details.serviceTier),
    cyberAccessProgram: auditCyberAccessProgram(details.cyberAccessProgram),
  };
}

export function toolAuditFact(
  threadId: unknown,
  turnId: unknown,
  itemValue: unknown,
  timestamp: unknown,
  startedAt: unknown,
  completedAt: unknown,
): AuditFact | undefined {
  const item = auditRecord(itemValue);
  const itemId = auditIdentifier(item?.id);
  const safeTurnId = auditIdentifier(turnId);
  if (!item || !itemId || !safeTurnId || typeof item.type !== "string") return undefined;
  const itemType = item.type.replace(/_/g, "").toLowerCase();
  const status = auditIdentifier(item.status)?.replace(/_/g, "").toLowerCase();
  let outcome: Extract<AuditFact, { kind: "tool" }>["outcome"] = "unknown";
  if (status === "failed" || status === "declined" || status === "error") outcome = "failure";
  else if (status === "completed" || status === "success") outcome = "success";

  let tool: string;
  switch (itemType) {
    case "commandexecution":
      tool = "command_execution";
      if (
        typeof (item.exit_code ?? item.exitCode) === "number" &&
        Number.isSafeInteger(item.exit_code ?? item.exitCode)
      ) {
        outcome = (item.exit_code ?? item.exitCode) === 0 ? "success" : "failure";
      }
      break;
    case "mcptoolcall": {
      const server = auditIdentifier(item.server ?? item.server_name ?? item.serverName);
      const name = auditIdentifier(item.tool ?? item.tool_name ?? item.toolName);
      const qualified = server && name ? `mcp__${server}__${name}` : "mcp_tool_call";
      tool = auditIdentifier(qualified) ?? "mcp_tool_call";
      const result = auditRecord(item.result);
      if (result?.isError === true || result?.is_error === true) outcome = "failure";
      break;
    }
    case "filechange":
      tool = "file_change";
      break;
    case "websearch":
      tool = "web_search";
      break;
    case "collabagenttoolcall":
      tool = "collab_agent_tool_call";
      break;
    case "dynamictoolcall":
      tool = auditIdentifier(item.tool ?? item.tool_name ?? item.toolName) ?? "dynamic_tool_call";
      break;
    default:
      return undefined;
  }

  const completedAtMs = auditTimestampMs(completedAt);
  const start = auditTimestampMs(startedAt);
  const startedAtMs =
    start !== undefined && (completedAtMs === undefined || start <= completedAtMs)
      ? start
      : undefined;
  const base = threadAuditIdentity(
    "tool",
    threadId,
    completedAtMs ?? timestamp,
    safeTurnId,
    itemId,
  );
  return (
    base && { ...base, kind: "tool", turnId: safeTurnId, tool, outcome, startedAtMs, completedAtMs }
  );
}

export function materializeAuditFact(fact: AuditFact, timezone: string): AuditFact {
  return { ...fact, date: dateKey(fact.observedAt, timezone) };
}

export function homeAuditIdentity(home: CodexHome): { homeId: string; homeLabel: string } {
  const path = resolve(home.path);
  const homeId = auditId("home", process.platform === "win32" ? path.toLowerCase() : path);
  const homeLabel = safeHomeLabel(home.label) ?? "Source";
  return { homeId, homeLabel };
}

export function headroomAuditFacts(
  rateLimits: unknown,
  timestamp: unknown,
  home: { homeId: string; homeLabel: string },
): AuditFact[] {
  const limits = auditRecord(rateLimits);
  const timestampMs = auditTimestampMs(timestamp);
  if (!limits || timestampMs === undefined) return [];

  const limitId = auditIdentifier(limits.limit_id ?? limits.limitId)?.toLowerCase();
  const facts: AuditFact[] = [];
  for (const rawWindow of [limits.primary, limits.secondary]) {
    const window = auditRecord(rawWindow);
    if (!window) continue;
    const windowMinutes = auditNonNegativeInteger(window.window_minutes ?? window.windowMinutes);
    const resetsAt = auditNonNegativeInteger(window.resets_at ?? window.resetsAt);
    const usedPercent = window.used_percent ?? window.usedPercent;
    if (
      !windowMinutes ||
      !resetsAt ||
      !auditTimestampMs(resetsAt * 1000) ||
      !isPercent(usedPercent)
    )
      continue;
    facts.push({
      ...identity(
        timestampMs,
        "headroom",
        home.homeId,
        limitId,
        windowMinutes,
        resetsAt,
        usedPercent,
        timestampMs,
      ),
      kind: "headroom",
      ...home,
      limitId,
      windowMinutes,
      resetsAt,
      usedPercent,
    });
  }
  return facts;
}

export function withAuditHome(
  fact: AuditFact,
  home: { homeId: string; homeLabel: string },
): AuditFact {
  if (
    fact.kind !== "headroom" ||
    (fact.homeId === home.homeId && fact.homeLabel === home.homeLabel)
  )
    return fact;
  const id = auditId(
    "headroom",
    home.homeId,
    fact.limitId,
    fact.windowMinutes,
    fact.resetsAt,
    fact.usedPercent,
    Date.parse(fact.observedAt),
  );
  return { ...fact, ...home, id };
}

export function delegationEdge(
  parentThreadId: unknown,
  childThreadId: unknown,
): DelegationEdge | undefined {
  const parent = auditIdentifier(parentThreadId);
  const child = auditIdentifier(childThreadId);
  return parent && child && parent !== child
    ? { parentThreadId: parent, childThreadId: child }
    : undefined;
}

export function parentThreadFromSource(value: unknown): unknown {
  let source: unknown = value;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source);
    } catch {
      return undefined;
    }
  }
  const subagent = auditRecord(auditRecord(source)?.subagent);
  const spawn = auditRecord(subagent?.thread_spawn ?? subagent?.threadSpawn);
  return spawn?.parent_thread_id ?? spawn?.parentThreadId;
}

export function isDelegationEdge(value: unknown): value is DelegationEdge {
  const row = auditRecord(value);
  return (
    row !== undefined &&
    Object.keys(row).length === 2 &&
    delegationEdge(row.parentThreadId, row.childThreadId) !== undefined
  );
}

export function mergeDelegationEdges(edges: readonly DelegationEdge[]): DelegationEdge[] {
  const unique = new Map<string, DelegationEdge>();
  for (const edge of edges) {
    unique.set(`${edge.childThreadId}\t${edge.parentThreadId}`, edge);
  }
  return [...unique.values()].sort(
    (a, b) =>
      a.childThreadId.localeCompare(b.childThreadId) ||
      a.parentThreadId.localeCompare(b.parentThreadId),
  );
}

export function uniqueDelegationParents(
  edges: readonly DelegationEdge[],
): Map<string, string | undefined> {
  const parents = new Map<string, string | undefined>();
  for (const { childThreadId, parentThreadId } of edges) {
    if (!parents.has(childThreadId)) parents.set(childThreadId, parentThreadId);
    else if (parents.get(childThreadId) !== parentThreadId) parents.set(childThreadId, undefined);
  }
  return parents;
}

export function isAuditFact(value: unknown): value is AuditFact {
  const row = auditRecord(value);
  if (
    !row ||
    !isAuditHash(row.id) ||
    typeof row.observedAt !== "string" ||
    observationTime(row.observedAt) !== row.observedAt ||
    typeof row.date !== "string" ||
    row.date.length !== 10 ||
    !observationTime(row.date)
  )
    return false;
  if (row.kind === "headroom") {
    return (
      (row.threadId === undefined || auditIdentifier(row.threadId) !== undefined) &&
      isAuditHash(row.homeId) &&
      safeHomeLabel(row.homeLabel) !== undefined &&
      (row.limitId === undefined || auditIdentifier(row.limitId) !== undefined) &&
      isPositiveInteger(row.windowMinutes) &&
      isPositiveInteger(row.resetsAt) &&
      auditTimestampMs(row.resetsAt * 1000) !== undefined &&
      isPercent(row.usedPercent) &&
      hasOnlyAuditFields(row, [
        "homeId",
        "homeLabel",
        "limitId",
        "windowMinutes",
        "resetsAt",
        "usedPercent",
      ])
    );
  }
  if (!auditIdentifier(row.threadId)) return false;
  switch (row.kind) {
    case "turn":
      return (
        auditIdentifier(row.turnId) !== undefined &&
        (row.outcome === "completed" ||
          row.outcome === "failed" ||
          row.outcome === "interrupted") &&
        (row.durationMs === undefined || auditNonNegativeInteger(row.durationMs) !== undefined) &&
        (row.timeToFirstTokenMs === undefined ||
          (auditNonNegativeInteger(row.timeToFirstTokenMs) !== undefined &&
            (typeof row.durationMs !== "number" ||
              Number(row.timeToFirstTokenMs) <= row.durationMs))) &&
        (row.model === undefined || auditIdentifier(row.model) !== undefined) &&
        (row.effort === undefined || auditIdentifier(row.effort) !== undefined) &&
        (row.serviceTier === undefined || auditIdentifier(row.serviceTier) !== undefined) &&
        (row.cyberAccessProgram === undefined ||
          auditCyberAccessProgram(row.cyberAccessProgram) !== undefined) &&
        hasOnlyAuditFields(row, [
          "turnId",
          "outcome",
          "durationMs",
          "timeToFirstTokenMs",
          "model",
          "effort",
          "serviceTier",
          "cyberAccessProgram",
        ])
      );
    case "tool":
      return (
        auditIdentifier(row.turnId) !== undefined &&
        auditIdentifier(row.tool) !== undefined &&
        (row.outcome === "success" || row.outcome === "failure" || row.outcome === "unknown") &&
        (row.startedAtMs === undefined || auditTimestampMs(row.startedAtMs) !== undefined) &&
        (row.completedAtMs === undefined || auditTimestampMs(row.completedAtMs) !== undefined) &&
        (typeof row.startedAtMs !== "number" ||
          typeof row.completedAtMs !== "number" ||
          row.startedAtMs <= row.completedAtMs) &&
        hasOnlyAuditFields(row, ["turnId", "tool", "outcome", "startedAtMs", "completedAtMs"])
      );
    case "context":
      return (
        auditNonNegativeInteger(row.inputTokens) !== undefined &&
        isPositiveInteger(row.windowTokens) &&
        hasOnlyAuditFields(row, ["inputTokens", "windowTokens"])
      );
    case "compaction":
      return hasOnlyAuditFields(row, []);
    case "assistant-message-coverage":
      return (
        isPositiveInteger(row.recordedItems) &&
        auditNonNegativeInteger(row.measuredItems) !== undefined &&
        Number(row.measuredItems) <= row.recordedItems &&
        (row.model === undefined || auditIdentifier(row.model) !== undefined) &&
        hasOnlyAuditFields(row, ["recordedItems", "measuredItems", "model"])
      );
    default:
      return false;
  }
}

function hasOnlyAuditFields(row: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(row).every((key) => AUDIT_ID_FIELDS.has(key) || fields.includes(key));
}

const AUDIT_ID_FIELDS = new Set(["id", "kind", "observedAt", "date", "threadId"]);

export function mergeAuditFacts(
  facts: readonly AuditFact[],
  from: string | null = null,
  to: string | null = null,
): AuditFact[] {
  const unique = new Map<string, AuditFact>();
  for (const fact of facts) {
    const first = unique.get(fact.id);
    if (!first) unique.set(fact.id, fact);
    else if (first.kind === "turn" && fact.kind === "turn" && first.outcome !== fact.outcome) {
      const terminal =
        first.outcome === "completed" ||
        (fact.outcome !== "completed" && fact.observedAt > first.observedAt)
          ? fact
          : first;
      const other = terminal === first ? fact : first;
      unique.set(fact.id, {
        ...terminal,
        model: terminal.model ?? other.model,
        effort: terminal.effort ?? other.effort,
        serviceTier: terminal.serviceTier ?? other.serviceTier,
        cyberAccessProgram: terminal.cyberAccessProgram ?? other.cyberAccessProgram,
      });
    } else if (first.kind === "turn" && fact.kind === "turn") {
      const durationMs = first.durationMs ?? fact.durationMs;
      const ttft = first.timeToFirstTokenMs ?? fact.timeToFirstTokenMs;
      unique.set(fact.id, {
        ...first,
        durationMs,
        timeToFirstTokenMs:
          ttft !== undefined && (durationMs === undefined || ttft <= durationMs) ? ttft : undefined,
        model: first.model ?? fact.model,
        effort: first.effort ?? fact.effort,
        serviceTier: first.serviceTier ?? fact.serviceTier,
        cyberAccessProgram: first.cyberAccessProgram ?? fact.cyberAccessProgram,
      });
    } else if (first.kind === "tool" && fact.kind === "tool" && first.tool === fact.tool) {
      const startedAtMs = first.startedAtMs ?? fact.startedAtMs;
      const completedAtMs = first.completedAtMs ?? fact.completedAtMs;
      unique.set(fact.id, {
        ...first,
        outcome: first.outcome === "unknown" ? fact.outcome : first.outcome,
        startedAtMs:
          startedAtMs !== undefined && completedAtMs !== undefined && startedAtMs > completedAtMs
            ? first.startedAtMs
            : startedAtMs,
        completedAtMs:
          startedAtMs !== undefined && completedAtMs !== undefined && startedAtMs > completedAtMs
            ? first.completedAtMs
            : completedAtMs,
      });
    } else if (
      first.kind === "assistant-message-coverage" &&
      fact.kind === "assistant-message-coverage"
    ) {
      const earliest = first.observedAt <= fact.observedAt ? first : fact;
      unique.set(fact.id, {
        ...earliest,
        recordedItems: Math.max(first.recordedItems, fact.recordedItems),
        measuredItems: Math.max(first.measuredItems, fact.measuredItems),
      });
    }
  }
  return [...unique.values()]
    .filter((fact) => clampDate(fact.date, from, to))
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
}

export function dailyAssistantMessageCoverage(
  facts: readonly Extract<AuditFact, { kind: "assistant-message-coverage" }>[],
  timezone: string,
): AuditFact[] {
  const unique = mergeAuditFacts(facts);
  const daily = new Map<string, Extract<AuditFact, { kind: "assistant-message-coverage" }>>();
  for (const fact of unique) {
    if (fact.kind !== "assistant-message-coverage") continue;
    const date = dateKey(fact.observedAt, timezone);
    const key = JSON.stringify([fact.threadId, date, fact.model]);
    const previous = daily.get(key);
    if (previous) {
      previous.recordedItems += fact.recordedItems;
      previous.measuredItems += fact.measuredItems;
    } else {
      daily.set(key, {
        ...fact,
        id: auditId(fact.kind, fact.threadId, date, ...(fact.model ? [fact.model] : [])),
        date,
      });
    }
  }
  return [...daily.values()];
}

function safeHomeLabel(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.trim() &&
    value.length <= 100 &&
    !/[\\/:\x00-\x1f\x7f]/.test(value)
    ? value
    : undefined;
}

function isAuditHash(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}
