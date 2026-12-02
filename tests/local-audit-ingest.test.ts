import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

import { isAuditFact, mergeAuditFacts } from "../src/local-audit";
import { ROLLOUT_PARSE_CACHE_FILENAME } from "../src/parse-cache";
import { collectRolloutEvents } from "../src/rollouts";

const record = (timestamp: string, type: string, payload: Record<string, unknown> = {}) => ({
  timestamp,
  type,
  payload,
});
const event = (timestamp: string, type: string, payload: Record<string, unknown> = {}) =>
  record(timestamp, "event_msg", { type, ...payload });
const time = (value: string) => `2026-10-${value}Z`;
const stamp = (value: string) => Date.parse(time(value));

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "local-audit-ingest-"));
  const sessions = join(home, "sessions");
  const archives = join(home, "archived_sessions");
  mkdirSync(sessions);
  mkdirSync(archives);
  return {
    home,
    sessions,
    archives,
    options: {
      homes: [{ path: home, label: "test source" }],
      timezone: "Asia/Kathmandu",
      from: null,
      to: null,
      cacheDir: join(home, "cache"),
    },
  };
}

test("extracts privacy-filtered terminal turns, outcomes, pressure, compactions, quotas and message coverage from a compressed rollout", async () => {
  const { home, archives, options } = fixture();
  const toolStart = stamp("01T18:14:30");
  const toolEnd = stamp("01T18:15:25");
  const resetsAt = stamp("08T00:00:00") / 1000;
  const tokenUsage = {
    model_context_window: 100,
    last_token_usage: { input_tokens: 120, output_tokens: 5, total_tokens: 125 },
    total_token_usage: { input_tokens: 120, output_tokens: 5, total_tokens: 125 },
  };
  const rateLimits = {
    limit_id: "codex",
    primary: { window_minutes: 10080, resets_at: resetsAt, used_percent: 67.5 },
    secondary: { window_minutes: 300, resets_at: resetsAt, used_percent: 12 },
  };
  const measured = {
    turn_id: "turn-completed",
    item: { type: "AgentMessage", id: "message-measured", content: "PRIVATE_CONTENT" },
    content_token_count: 7,
    started_at_ms: toolStart,
    completed_at_ms: toolEnd,
  };
  const rows = [
    record(time("01T18:13:00"), "session_meta", { id: "main-thread" }),
    event(time("01T18:13:00"), "task_started", { turn_id: "turn-completed" }),
    record(time("01T18:13:00"), "turn_context", {
      turn_id: "turn-completed",
      model: "gpt-test",
      effort: "high",
    }),
    event(time("01T18:14:10"), "item_completed", {
      turn_id: "turn-completed",
      item: { type: "AgentMessage", id: "message-unmeasured" },
    }),
    event(time("01T18:14:15"), "token_count", { info: tokenUsage }),
    event(time("01T18:14:16"), "token_count", { info: tokenUsage, rate_limits: rateLimits }),
    event(time("01T18:15:25"), "item_completed", measured),
    event(time("01T18:15:25"), "item_completed", measured),
    event(time("01T18:15:25"), "item_completed", {
      turn_id: "turn-completed",
      started_at_ms: toolStart,
      completed_at_ms: toolEnd,
      item: {
        type: "CommandExecution",
        id: "command-1",
        status: "completed",
        exitCode: 8,
        command: "PRIVATE_COMMAND",
        cwd: "PRIVATE_PATH",
        aggregatedOutput: "PRIVATE_OUTPUT",
      },
    }),
    event(time("01T18:15:25"), "item_completed", {
      turn_id: "turn-completed",
      item: {
        type: "McpToolCall",
        id: "mcp-1",
        server: "tracker",
        tool: "find_issue",
        status: "completed",
        arguments: { key: "PRIVATE_ARG" },
        result: { isError: true, text: "PRIVATE_ERROR" },
      },
    }),
    record(time("01T18:15:30"), "compacted", { message: "PRIVATE_COMPACTION" }),
    event(time("01T18:15:30"), "item_completed", {
      turn_id: "turn-completed",
      item: { type: "ContextCompaction", id: "compaction-projection" },
    }),
    event(time("01T18:15:40"), "task_complete", {
      turn_id: "turn-completed",
      duration_ms: 160_000,
      time_to_first_token_ms: 120,
    }),
    event(time("01T18:16:00"), "task_started", { turn_id: "turn-aborted" }),
    event(time("01T18:16:10"), "turn_aborted", { reason: "PRIVATE_ABORT" }),
    event(time("01T18:16:11"), "token_count", {
      info: null,
      rate_limits: { ...rateLimits, secondary: null },
    }),
  ];
  writeFileSync(
    join(archives, "rollout-main.jsonl.zst"),
    Bun.zstdCompressSync(rows.map((row) => JSON.stringify(row)).join("\n")),
  );

  const local = await collectRolloutEvents(options);
  const warm = await collectRolloutEvents({
    ...options,
    timezone: "UTC",
    homes: [{ path: home, label: "renamed" }],
  });
  expect(warm.cache.hits).toBe(1);
  expect(local.auditFacts.every(isAuditFact)).toBe(true);
  expect(local.auditFacts.filter((fact) => fact.kind === "context")).toEqual([
    expect.objectContaining({ inputTokens: 120, windowTokens: 100, date: "2026-10-01" }),
  ]);
  expect(local.auditFacts.filter((fact) => fact.kind === "tool")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        tool: "command_execution",
        outcome: "failure",
        startedAtMs: toolStart,
        completedAtMs: toolEnd,
      }),
      expect.objectContaining({ tool: "mcp__tracker__find_issue", outcome: "failure" }),
    ]),
  );
  expect(local.auditFacts.filter((fact) => fact.kind === "tool")).toHaveLength(2);
  expect(local.auditFacts.filter((fact) => fact.kind === "compaction")).toHaveLength(1);
  expect(local.auditFacts.filter((fact) => fact.kind === "turn")).toEqual([
    expect.objectContaining({
      turnId: "turn-completed",
      outcome: "completed",
      model: "gpt-test",
      effort: "high",
      timeToFirstTokenMs: 120,
      date: "2026-10-02",
    }),
    expect.objectContaining({ turnId: "turn-aborted", outcome: "interrupted" }),
  ]);
  const headroom = local.auditFacts.filter((fact) => fact.kind === "headroom");
  expect(headroom.map(({ windowMinutes }) => windowMinutes).sort()).toEqual([10080, 10080, 300]);
  expect(
    headroom.every(
      ({ homeLabel, homeId, limitId }) =>
        homeLabel === "test source" && /^[a-f0-9]{64}$/.test(homeId) && limitId === "codex",
    ),
  ).toBe(true);
  expect(
    warm.auditFacts
      .filter((fact) => fact.kind === "headroom")
      .map(({ homeLabel, date }) => [homeLabel, date]),
  ).toEqual([
    ["renamed", "2026-10-01"],
    ["renamed", "2026-10-01"],
    ["renamed", "2026-10-01"],
  ]);
  expect(
    local.auditFacts
      .filter((fact) => fact.kind === "assistant-message-coverage")
      .map(({ date, recordedItems, measuredItems }) => [date, recordedItems, measuredItems]),
  ).toEqual([
    ["2026-10-01", 1, 0],
    ["2026-10-02", 1, 1],
  ]);
  expect(warm.auditFacts.filter((fact) => fact.kind === "assistant-message-coverage")).toEqual([
    expect.objectContaining({
      date: "2026-10-01",
      recordedItems: 2,
      measuredItems: 1,
      model: "gpt-test",
    }),
  ]);
  expect(mergeAuditFacts([...warm.auditFacts, ...warm.auditFacts])).toEqual(warm.auditFacts);
  expect(warm.timingSamples.filter((sample) => sample.kind === "assistant-message")).toHaveLength(
    1,
  );
  expect(JSON.stringify(local.auditFacts)).not.toContain("PRIVATE_");
  expect(
    isAuditFact({
      ...local.auditFacts.find((fact) => fact.kind === "tool"),
      command: "PRIVATE_COMMAND",
    }),
  ).toBe(false);
});

test("reads SQLite delegation and projected terminal turns with native precedence and rollout timing", async () => {
  const { home, archives, options } = fixture();
  const root = "native-root";
  const child = "native-child";
  const childPath = join(archives, "rollout-native-child.jsonl.zst");
  function spawn(id: string) {
    return { subagent: { thread_spawn: { parent_thread_id: id } } };
  }
  writeFileSync(
    childPath,
    Bun.zstdCompressSync(
      [
        record(time("01T18:10:00"), "session_meta", {
          id: child,
          source: spawn("wrong-rollout-root"),
        }),
        event("2026-10-01T18:10:00.010Z", "task_started", { turn_id: "done" }),
        record("2026-10-01T18:10:00.011Z", "turn_context", {
          turn_id: "done",
          model: "gpt-test",
          service_tier: "default",
          cyber_access_program: "daybreak_red",
        }),
        event("2026-10-01T18:10:02.321Z", "task_complete", {
          turn_id: "done",
          time_to_first_token_ms: 25,
        }),
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    ),
  );
  writeFileSync(
    join(archives, "rollout-no-sqlite-child.jsonl.zst"),
    Bun.zstdCompressSync(
      JSON.stringify(
        record(time("01T18:10:00"), "session_meta", {
          id: "rollout-child",
          source: spawn("source-child"),
        }),
      ),
    ),
  );
  const state = new Database(join(home, "state_5.sqlite"));
  state.exec("pragma journal_mode = wal");
  state.exec(
    "create table threads (id text, rollout_path text, source text); create table thread_spawn_edges (parent_thread_id text, child_thread_id text);",
  );
  state
    .query("insert into threads values (?, ?, ?)")
    .run(child, childPath, JSON.stringify(spawn("wrong-source-root")));
  state
    .query("insert into threads values (?, ?, ?)")
    .run("source-child", "", JSON.stringify(spawn(root)));
  state.query("insert into threads values (?, ?, ?)").run("conflicting-child", "", null);
  const addEdge = state.query("insert into thread_spawn_edges values (?, ?)");
  addEdge.run(root, child);
  addEdge.run(root, "conflicting-child");
  addEdge.run("another-native-root", "conflicting-child");

  const history = new Database(join(home, "thread_history_2.sqlite"));
  history.exec("pragma journal_mode = wal");
  history.exec(
    "create table thread_turns (thread_id text, turn_id text, status text, completed_at integer, duration_ms integer, error_json text)",
  );
  const insert = history.query("insert into thread_turns values (?, ?, ?, ?, ?, ?)");
  insert.run(child, "done", "completed", stamp("01T18:10:02") / 1000, 100, null);
  insert.run(child, "failed", "failed", stamp("01T18:10:05") / 1000, 200, "PRIVATE_ERROR");
  insert.run(child, "open", "inProgress", null, null, null);
  const olderHistory = new Database(join(home, "thread_history_1.sqlite"));
  olderHistory.exec(
    "create table thread_turns (thread_id text, turn_id text, status text, completed_at integer, duration_ms integer)",
  );
  const oldInsert = olderHistory.query("insert into thread_turns values (?, ?, ?, ?, ?)");
  oldInsert.run(child, "done", "interrupted", stamp("01T18:10:01") / 1000, 500);
  oldInsert.run(child, "open", "interrupted", stamp("01T18:10:01") / 1000, 500);
  try {
    const local = await collectRolloutEvents(options);
    expect(local.delegationEdges).toEqual([
      { parentThreadId: "another-native-root", childThreadId: "conflicting-child" },
      { parentThreadId: root, childThreadId: "conflicting-child" },
      { parentThreadId: root, childThreadId: child },
      { parentThreadId: "source-child", childThreadId: "rollout-child" },
      { parentThreadId: root, childThreadId: "source-child" },
    ]);
    expect(local.threads.find((thread) => thread.threadId === child)?.parentThreadId).toBe(root);
    expect(
      local.threads.find((thread) => thread.threadId === "conflicting-child")?.parentThreadId,
    ).toBeUndefined();
    expect(local.auditFacts.filter((fact) => fact.kind === "turn")).toEqual([
      expect.objectContaining({
        turnId: "done",
        outcome: "completed",
        model: "gpt-test",
        serviceTier: "default",
        cyberAccessProgram: "daybreak_red",
        observedAt: "2026-10-01T18:10:02.321Z",
        durationMs: 100,
        timeToFirstTokenMs: 25,
      }),
      expect.objectContaining({ turnId: "failed", outcome: "failed", durationMs: 200 }),
    ]);
    expect(JSON.stringify(local.auditFacts)).not.toContain("PRIVATE_ERROR");
    const excluded = await collectRolloutEvents({ ...options, from: "2026-10-02" });
    expect(excluded.auditFacts).toHaveLength(0);
  } finally {
    olderHistory.close();
    history.close();
    state.close();
  }
});

test("records terminal-turn service tiers and cyber programs from matching rollout evidence and upgrades old v6 entries", async () => {
  const { sessions, options } = fixture();
  const path = join(sessions, "rollout-dimensions.jsonl");
  const rows = [
    record(time("01T18:10:00"), "session_meta", { id: "dimension-thread" }),
    event(time("01T18:10:01"), "task_started", { turn_id: "missing" }),
    record(time("01T18:10:02"), "turn_context", {
      turn_id: "missing",
      model: "gpt-test",
      effort: "medium",
    }),
    event(time("01T18:10:05"), "task_complete", { turn_id: "missing", duration_ms: 4_000 }),
    event(time("01T18:10:06"), "thread_settings_applied", {
      thread_settings: { model: "gpt-test", service_tier: "default" },
    }),
    event(time("01T18:10:07"), "task_started", { turn_id: "blue" }),
    record(time("01T18:10:08"), "turn_context", {
      turn_id: "blue",
      model: "gpt-test",
      effort: "high",
      cyber_access_program: "daybreak_blue",
    }),
    event(time("01T18:10:09"), "thread_settings_applied", {
      thread_settings: { model: "gpt-test", service_tier: "ultrafast" },
    }),
    event(time("01T18:10:10"), "task_failed", { turn_id: "blue" }),
    record(time("01T18:10:11"), "turn_context", {
      turn_id: "standard",
      model: "gpt-test",
      effort: "low",
      service_tier: "priority",
      cyber_access_program: "standard",
    }),
    event(time("01T18:10:12"), "task_started", { turn_id: "standard" }),
    event(time("01T18:10:13"), "turn_aborted", { turn_id: "standard" }),
    event(time("01T18:10:14"), "task_started", { turn_id: "omitted" }),
    record(time("01T18:10:15"), "turn_context", {
      turn_id: "omitted",
      model: "gpt-test",
      effort: "medium",
    }),
    event(time("01T18:10:16"), "thread_settings_applied", {
      thread_settings: { model: "gpt-test" },
    }),
    event(time("01T18:10:17"), "task_complete", { turn_id: "omitted", duration_ms: 3_000 }),
    record(time("01T18:10:18"), "turn_context", {
      turn_id: "other",
      model: "gpt-test",
      service_tier: "priority",
      cyber_access_program: "daybreak_red",
    }),
    event(time("01T18:10:19"), "task_complete", { turn_id: "unmatched" }),
  ];
  writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n"));

  const fresh = await collectRolloutEvents(options);
  const turns = fresh.auditFacts.filter((fact) => fact.kind === "turn");
  expect(
    turns.map(({ turnId, serviceTier, cyberAccessProgram }) => [
      turnId,
      serviceTier,
      cyberAccessProgram,
    ]),
  ).toEqual([
    ["missing", undefined, undefined],
    ["blue", "ultrafast", "daybreak_blue"],
    ["standard", "priority", "standard"],
    ["omitted", undefined, undefined],
    ["unmatched", undefined, undefined],
  ]);
  expect(turns.every(isAuditFact)).toBe(true);
  expect(isAuditFact({ ...turns[0], cyberAccessProgram: "unknown-program" })).toBe(false);
  expect(isAuditFact({ ...turns[0], serviceTier: "../../private" })).toBe(false);

  const cachePath = join(options.cacheDir, ROLLOUT_PARSE_CACHE_FILENAME);
  const legacy = JSON.parse(zstdDecompressSync(readFileSync(cachePath)).toString("utf8"));
  const entry = legacy.files[path];
  delete entry.turnDimensions;
  for (const fact of entry.auditFacts) {
    delete fact.serviceTier;
    delete fact.cyberAccessProgram;
  }
  expect(entry.auditFacts.every(isAuditFact)).toBe(true);
  writeFileSync(cachePath, Bun.zstdCompressSync(JSON.stringify(legacy)));

  const upgraded = await collectRolloutEvents(options);
  expect(upgraded.cache).toMatchObject({ version: 6, invalidations: 1 });
  expect(upgraded.auditFacts).toEqual(fresh.auditFacts);
  const warm = await collectRolloutEvents(options);
  expect(warm.cache).toMatchObject({ version: 6, hits: 1, invalidations: 0 });
  expect(warm.auditFacts).toEqual(fresh.auditFacts);
});
