import type { CapabilityUsageEvent, TimingSample, TokenEvent } from "./types";
import type { AuditFact, DelegationEdge } from "./local-audit";

import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

import { ensureDir, fileExists } from "./util";
import { isTimingSample } from "./observations";
import { isAuditFact, isDelegationEdge } from "./local-audit";

export const ROLLOUT_PARSE_CACHE_VERSION = 6 as const;

export type CachedRollout = {
  size: number;
  mtimeMs: number;
  events: TokenEvent[];
  timingSamples: TimingSample[];
  capabilityEvents: CapabilityUsageEvent[];
  auditFacts: AuditFact[];
  turnDimensions?: true;
  delegationEdges: DelegationEdge[];
  parseErrors: Array<{ path: string; line?: number; error: string }>;
};

export type RolloutParseCache = {
  entries: Map<string, CachedRollout>;
  readError?: string;
  loadedCompressed?: boolean;
};

type SerializedCache = {
  version: number;
  files: Record<string, CachedRollout>;
};

const PLAINTEXT_CACHE_FILENAME = `rollouts-v${ROLLOUT_PARSE_CACHE_VERSION}.json`;
export const ROLLOUT_PARSE_CACHE_FILENAME = `${PLAINTEXT_CACHE_FILENAME}.zst`;
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const MAX_JSON_BYTES = 512 * 1024 * 1024;

export function loadRolloutParseCache(cacheDir?: string): RolloutParseCache {
  const entries = new Map<string, CachedRollout>();

  if (!cacheDir) {
    return { entries };
  }

  let readError: string | undefined;
  for (const [filename, compressed] of [
    [ROLLOUT_PARSE_CACHE_FILENAME, true],
    [PLAINTEXT_CACHE_FILENAME, false],
  ] as const) {
    const path = join(cacheDir, filename);
    if (!fileExists(path)) continue;

    try {
      if (statSync(path).size > (compressed ? MAX_CACHE_BYTES : MAX_JSON_BYTES)) {
        readError ??= "Ignored a rollout parse cache larger than the maximum supported size";
        continue;
      }
      const bytes = readFileSync(path);
      const json = (
        compressed ? zstdDecompressSync(bytes, { maxOutputLength: MAX_JSON_BYTES }) : bytes
      ).toString("utf8");
      const parsed = JSON.parse(json) as unknown;
      if (
        !isRecord(parsed) ||
        parsed.version !== ROLLOUT_PARSE_CACHE_VERSION ||
        !isRecord(parsed.files)
      ) {
        readError ??= "Ignored an incompatible or malformed rollout parse cache";
        continue;
      }

      for (const [rolloutPath, value] of Object.entries(parsed.files)) {
        if (isCachedRollout(value)) entries.set(rolloutPath, value);
      }
      return { entries, readError, loadedCompressed: compressed };
    } catch (error) {
      readError ??= error instanceof Error ? error.message : String(error);
    }
  }
  return { entries, readError };
}

export function saveRolloutParseCache(
  cacheDir: string | undefined,
  cache: RolloutParseCache,
): string | undefined {
  if (!cacheDir) {
    return undefined;
  }

  const files = Object.fromEntries(cache.entries);
  const document: SerializedCache = {
    version: ROLLOUT_PARSE_CACHE_VERSION,
    files,
  };
  const path = join(cacheDir, ROLLOUT_PARSE_CACHE_FILENAME);
  const temporaryPath = `${path}.${randomUUID()}.tmp`;

  try {
    const json = JSON.stringify(document);
    if (Buffer.byteLength(json) > MAX_JSON_BYTES)
      return "Rollout parse cache exceeded the maximum supported JSON size";
    const compressed = Bun.zstdCompressSync(json);
    if (compressed.byteLength > MAX_CACHE_BYTES)
      return "Rollout parse cache exceeded the maximum supported compressed size";
    ensureDir(cacheDir);
    writeFileSync(temporaryPath, compressed);
    renameSync(temporaryPath, path);

    return undefined;
  } catch (error) {
    try {
      unlinkSync(temporaryPath);
    } catch {
      /* The temporary file may not have been created */
    }
    return error instanceof Error ? error.message : String(error);
  }
}

export function rolloutFileState(path: string): { size: number; mtimeMs: number } | undefined {
  try {
    const stat = statSync(path);

    if (!stat.isFile()) {
      return undefined;
    }

    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return undefined;
  }
}

function isCachedRollout(value: unknown): value is CachedRollout {
  return (
    isRecord(value) &&
    isNonNegativeNumber(value.size) &&
    isNonNegativeNumber(value.mtimeMs) &&
    Array.isArray(value.events) &&
    value.events.every(isTokenEvent) &&
    Array.isArray(value.timingSamples) &&
    value.timingSamples.every(isTimingSample) &&
    Array.isArray(value.capabilityEvents) &&
    value.capabilityEvents.every(isCapabilityEvent) &&
    Array.isArray(value.auditFacts) &&
    value.auditFacts.every(isAuditFact) &&
    (value.turnDimensions === undefined || value.turnDimensions === true) &&
    Array.isArray(value.delegationEdges) &&
    value.delegationEdges.every(isDelegationEdge) &&
    Array.isArray(value.parseErrors) &&
    value.parseErrors.every(isParseError)
  );
}

function isParseError(value: unknown): value is { path: string; line?: number; error: string } {
  return (
    isRecord(value) &&
    typeof value.path === "string" &&
    typeof value.error === "string" &&
    (value.line === undefined || (Number.isInteger(value.line) && Number(value.line) > 0))
  );
}

function isTokenEvent(value: unknown): value is TokenEvent {
  if (
    !isRecord(value) ||
    typeof value.eventId !== "string" ||
    typeof value.homePath !== "string" ||
    typeof value.homeLabel !== "string" ||
    typeof value.rolloutPath !== "string" ||
    typeof value.threadId !== "string" ||
    typeof value.timestamp !== "string" ||
    typeof value.date !== "string" ||
    typeof value.model !== "string" ||
    !isRecord(value.breakdown)
  ) {
    return false;
  }

  const breakdown = value.breakdown;

  return [
    "totalTokens",
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
    "reasoningOutputTokens",
  ].every((key) => isNonNegativeNumber(breakdown[key]));
}

function isCapabilityEvent(value: unknown): value is CapabilityUsageEvent {
  return (
    isRecord(value) &&
    typeof value.eventId === "string" &&
    typeof value.homePath === "string" &&
    typeof value.homeLabel === "string" &&
    typeof value.rolloutPath === "string" &&
    typeof value.threadId === "string" &&
    typeof value.timestamp === "string" &&
    typeof value.date === "string" &&
    (value.kind === "skill" || value.kind === "plugin") &&
    typeof value.name === "string" &&
    typeof value.detail === "string" &&
    !(value.kind === "plugin" && value.detail.includes("plugin inferred from namespace"))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
