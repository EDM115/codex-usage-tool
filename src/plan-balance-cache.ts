import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

import { isPlanLimitBalanceHistory, normalizePlanLimitBalanceHistory } from "./analytics-extended";
import type { WhamPlanLimitBalanceHistory } from "./types";

const CACHE_TTL_MS = 5 * 60_000;
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

type PlanBalanceCache = {
  path: string;
  scope: string;
  history?: WhamPlanLimitBalanceHistory;
  fresh: boolean;
};

export function readPlanBalanceCache(cacheDir: string | undefined, accountId: string | undefined, endpoint: string, windowMinutes: 300 | 10080, now: number): PlanBalanceCache | undefined {
  if (!cacheDir || !accountId) return undefined;
  const scope = createHash("sha256").update(JSON.stringify([accountId, endpoint])).digest("hex");
  const path = join(cacheDir, `plan-balance-v1-${scope}.json.zst`);
  const miss = { path, scope, fresh: false };
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_COMPRESSED_BYTES) return miss;
    const bytes = readFileSync(path);
    if (bytes.byteLength > MAX_COMPRESSED_BYTES) return miss;
    const saved = JSON.parse(zstdDecompressSync(bytes, { maxOutputLength: MAX_JSON_BYTES }).toString("utf8"));
    if (saved?.version !== 1 || saved.scope !== scope || !isPlanLimitBalanceHistory(saved.history) || !saved.history.capturedAt) return miss;
    const age = now - Date.parse(saved.history.capturedAt);
    const history = normalizePlanLimitBalanceHistory(saved.history, windowMinutes);
    if (!history || age < 0) return miss;
    return { path, scope, history, fresh: age < CACHE_TTL_MS };
  } catch {
    return miss;
  }
}

export function writePlanBalanceCache(cache: PlanBalanceCache, history: WhamPlanLimitBalanceHistory): void {
  const temporary = `${cache.path}.${randomUUID()}.tmp`;
  try {
    const json = JSON.stringify({ version: 1, scope: cache.scope, history });
    if (Buffer.byteLength(json) > MAX_JSON_BYTES) return;
    const compressed = Bun.zstdCompressSync(json);
    if (compressed.byteLength > MAX_COMPRESSED_BYTES) return;
    mkdirSync(dirname(cache.path), { recursive: true });
    writeFileSync(temporary, compressed, { flag: "wx", mode: 0o600 });
    renameSync(temporary, cache.path);
  } catch {
    // Cache failures must not hide a successful API response
    try {
      unlinkSync(temporary);
    } catch {
      /* No temporary file to remove */
    }
  }
}
