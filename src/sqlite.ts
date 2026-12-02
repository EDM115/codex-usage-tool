import type { ProgressSink } from "./progress";
import type { CodexHome, LocalThreadSummary, ThreadMetadata } from "./types";
import type { AuditFact, DelegationEdge } from "./local-audit";

import { Database } from "bun:sqlite";
import { openSync, readSync, closeSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { fileExists, pluralize } from "./util";
import {
  auditIdentifier,
  delegationEdge,
  mergeDelegationEdges,
  parentThreadFromSource,
  turnAuditFact,
  uniqueDelegationParents,
} from "./local-audit";

export type SqliteDiscovery = {
  rolloutPaths: string[];
  homeByRolloutPath: Map<string, CodexHome>;
  metadataByThreadId: Map<string, ThreadMetadata>;
  threads: LocalThreadSummary[];
  auditFacts: AuditFact[];
  delegationEdges: DelegationEdge[];
  sqliteDatabases: number;
  sqliteThreads: number;
};

export function discoverFromSqlite(homes: CodexHome[], progress?: ProgressSink): SqliteDiscovery {
  const homeByRolloutPath = new Map<string, CodexHome>();
  const metadataByThreadId = new Map<string, ThreadMetadata>();
  const threads = new Map<string, LocalThreadSummary>();
  const nativeEdges: DelegationEdge[] = [];
  const sourceEdges: DelegationEdge[] = [];
  const rolloutEdges: DelegationEdge[] = [];
  const turnHistory: AuditFact[] = [];
  const seenProjectedTurns = new Set<string>();
  let sqliteDatabases = 0;
  let sqliteThreads = 0;
  const dbPaths = homes.flatMap((home) =>
    databasePaths(home.path, /^state_\d+\.sqlite$/i).map((dbPath) => ({ home, dbPath })),
  );

  if (dbPaths.length === 0) {
    progress?.statusDone(`SQLite metadata : 0 ${pluralize("database", 0)}`);
  }

  for (const [index, item] of dbPaths.entries()) {
    const message = `SQLite read ${index + 1}/${dbPaths.length} : ${item.home.label}`;
    progress?.status(message);
    const state = readState(item.dbPath);

    if (state) {
      sqliteDatabases += 1;
      sqliteThreads += state.rows.length;
      for (const edge of state.edges) nativeEdges.push(edge);
      const byChild = uniqueDelegationParents(state.edges);

      for (const row of state.rows) {
        const rolloutPath = String(row.rollout_path ?? "");
        const threadId = String(row.id ?? "");

        if (!threadId) {
          continue;
        }

        const sourceEdge = delegationEdge(parentThreadFromSource(row.source), threadId);
        if (sourceEdge) sourceEdges.push(sourceEdge);
        else if (!byChild.has(threadId) && rolloutPath && !/\.zst$/i.test(rolloutPath)) {
          const edge = delegationEdge(parentThreadIdFromRollout(rolloutPath), threadId);
          if (edge) rolloutEdges.push(edge);
        }

        const metadata: ThreadMetadata = {
          threadId,
          rolloutPath,
          title:
            optionalString(row.name) ??
            optionalString(row.title) ??
            optionalString(row.preview)?.slice(0, 60),
          createdAt: sqliteTimestamp(row.created_at_ms ?? row.created_at),
          updatedAt: sqliteTimestamp(row.updated_at_ms ?? row.updated_at),
          model: optionalString(row.model),
          reasoningEffort: optionalString(row.reasoning_effort),
          source: optionalString(row.source),
          tokensUsed: Number(row.tokens_used ?? 0),
          archived: Number(row.archived ?? 0) === 1,
        };
        metadataByThreadId.set(threadId, metadata);
        threads.set(threadId, {
          threadId,
          title: metadata.title ?? "Untitled chat",
          createdAt: metadata.createdAt ?? null,
          updatedAt: metadata.updatedAt ?? null,
          parentThreadId: metadata.parentThreadId,
          archived: metadata.archived ?? false,
          homeLabel: item.home.label,
          homePath: item.home.path,
        });

        if (rolloutPath && fileExists(rolloutPath)) {
          const path = resolve(rolloutPath);
          if (!homeByRolloutPath.has(path)) homeByRolloutPath.set(path, item.home);
        }
      }
    }

    progress?.statusProgress(message, index + 1, dbPaths.length);
  }

  if (dbPaths.length > 0) {
    progress?.statusDone(
      `SQLite metadata : ${sqliteDatabases} ${pluralize("database", sqliteDatabases)}, ${sqliteThreads} ${pluralize("thread row", sqliteThreads)}`,
    );
  }

  for (const home of homes) {
    const historyPaths = databasePaths(home.path, /^thread_history_\d+\.sqlite$/i);
    for (const path of historyPaths.sort((a, b) => databaseVersion(b) - databaseVersion(a))) {
      readTurnHistory(path, turnHistory, seenProjectedTurns);
    }
  }
  const nativeChildren = new Set(nativeEdges.map(({ childThreadId }) => childThreadId));
  const sourceChildren = new Set(sourceEdges.map(({ childThreadId }) => childThreadId));
  const delegationEdges = mergeDelegationEdges([
    ...nativeEdges,
    ...sourceEdges.filter(({ childThreadId }) => !nativeChildren.has(childThreadId)),
    ...rolloutEdges.filter(
      ({ childThreadId }) =>
        !nativeChildren.has(childThreadId) && !sourceChildren.has(childThreadId),
    ),
  ]);
  for (const [childThreadId, parentThreadId] of uniqueDelegationParents(delegationEdges)) {
    const metadata = metadataByThreadId.get(childThreadId);
    const thread = threads.get(childThreadId);
    if (metadata) metadata.parentThreadId = parentThreadId;
    if (thread) thread.parentThreadId = parentThreadId;
  }

  return {
    rolloutPaths: [...homeByRolloutPath.keys()],
    homeByRolloutPath,
    metadataByThreadId,
    threads: [...threads.values()],
    auditFacts: turnHistory,
    delegationEdges,
    sqliteDatabases,
    sqliteThreads,
  };
}

function databasePaths(home: string, match: RegExp): string[] {
  const dirs = [home, join(home, "sqlite")];
  const out: string[] = [];

  for (const dir of dirs) {
    let names: string[];

    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }

    for (const name of names) {
      if (match.test(name)) {
        out.push(join(dir, name));
      }
    }
  }

  return out;
}

function databaseVersion(path: string): number {
  return Number(path.match(/_(\d+)\.sqlite$/i)?.[1] ?? 0);
}

function readState(
  dbPath: string,
): { rows: Record<string, unknown>[]; edges: DelegationEdge[] } | null {
  let db: Database | null = null;

  try {
    db = new Database(dbPath, { readonly: true });
    const hasThreads = db
      .query("select 1 as ok from sqlite_master where type = 'table' and name = 'threads'")
      .get() as { ok: number } | null;

    if (!hasThreads) {
      return null;
    }

    const columns = new Set(
      (db.query("pragma table_info(threads)").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );
    const selected = [
      "id",
      "rollout_path",
      "source",
      "tokens_used",
      "archived",
      "model",
      "reasoning_effort",
      "name",
      "title",
      "preview",
      "created_at_ms",
      "created_at",
      "updated_at_ms",
      "updated_at",
    ].filter((column) => columns.has(column));
    const rows = db.query(`select ${selected.join(", ")} from threads`).all() as Array<
      Record<string, unknown>
    >;
    const edges: DelegationEdge[] = [];
    const edgeColumns = new Set(
      db
        .query("pragma table_info(thread_spawn_edges)")
        .all()
        .map((row) => (row as { name: string }).name),
    );
    if (edgeColumns.has("parent_thread_id") && edgeColumns.has("child_thread_id")) {
      for (const row of db
        .query("select parent_thread_id, child_thread_id from thread_spawn_edges")
        .all() as Array<Record<string, unknown>>) {
        const edge = delegationEdge(row.parent_thread_id, row.child_thread_id);
        if (edge) edges.push(edge);
      }
    }
    return { rows, edges };
  } catch {
    return null;
  } finally {
    db?.close(false);
  }
}

function readTurnHistory(dbPath: string, facts: AuditFact[], seenTurns: Set<string>): void {
  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const columns = new Set(
      db
        .query("pragma table_info(thread_turns)")
        .all()
        .map((row) => (row as { name: string }).name),
    );
    if (!["thread_id", "turn_id", "status", "completed_at"].every((field) => columns.has(field)))
      return;
    const duration = columns.has("duration_ms") ? "duration_ms" : "null as duration_ms";
    for (const value of db
      .query(`select thread_id, turn_id, status, completed_at, ${duration} from thread_turns`)
      .iterate()) {
      const row = value as Record<string, unknown>;
      const threadId = auditIdentifier(row.thread_id);
      const turnId = auditIdentifier(row.turn_id);
      if (!threadId || !turnId) continue;
      const key = `${threadId}\t${turnId}`;
      if (seenTurns.has(key)) continue;
      seenTurns.add(key);
      const status = row.status;
      if (status !== "completed" && status !== "failed" && status !== "interrupted") continue;
      const timestamp =
        typeof row.completed_at === "number"
          ? row.completed_at > 1e12
            ? row.completed_at
            : row.completed_at * 1000
          : undefined;
      const fact = turnAuditFact(threadId, turnId, timestamp, status, {
        durationMs: row.duration_ms,
      });
      if (fact) facts.push(fact);
    }
  } catch {
    // History is an optional projection available in some Codex homes
  } finally {
    db?.close(false);
  }
}

function sqliteTimestamp(value: unknown): string | undefined {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  const date = new Date(numeric > 1e12 ? numeric : numeric * 1000);
  return Number.isNaN(date.valueOf()) ? undefined : date.toISOString();
}

function parentThreadIdFromRollout(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(16384);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    const firstLine = buffer.toString("utf8", 0, bytes).split("\n", 1)[0];
    const payload = JSON.parse(firstLine).payload;
    return (
      optionalString(parentThreadFromSource(payload?.source)) ??
      optionalString(payload?.parent_thread_id)
    );
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}
