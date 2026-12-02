import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRolloutEvents } from "../src/rollouts";
import { ROLLOUT_PARSE_CACHE_FILENAME, ROLLOUT_PARSE_CACHE_VERSION } from "../src/parse-cache";

const record = (tokens: number) =>
  JSON.stringify({
    timestamp: "2026-10-01T00:00:00Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: tokens, total_tokens: tokens } },
    },
  });

test("compressed archives stream JSONL, reuse cache, invalidate changes and prune replaced plaintext", async () => {
  const home = mkdtempSync(join(tmpdir(), "compressed-rollouts-"));
  const archives = join(home, "archived_sessions");
  mkdirSync(archives);
  mkdirSync(join(home, "sessions"));
  const plain = join(archives, "rollout-test.jsonl");
  const compressed = `${plain}.zst`;
  const cacheDir = join(home, "cache");
  const options = {
    homes: [{ path: home, label: "test" }],
    timezone: "UTC",
    from: null,
    to: null,
    cacheDir,
  };
  const text = `${JSON.stringify({
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "unicode   preserved" }],
    },
  })}\r\n${record(10)}`;
  writeFileSync(plain, text);
  const initial = await collectRolloutEvents(options);
  renameSync(plain, join(home, "original"));
  writeFileSync(compressed, Bun.zstdCompressSync(text));
  const cold = await collectRolloutEvents(options);
  const warm = await collectRolloutEvents(options);
  expect(cold.events.map((e) => e.breakdown)).toEqual(initial.events.map((e) => e.breakdown));
  expect(cold.coverage).toMatchObject({ discoveredFiles: 1, parsedFiles: 1, malformedLines: 0 });
  expect(warm.cache.hits).toBe(1);
  const cache = JSON.parse(
    Bun.zstdDecompressSync(readFileSync(join(cacheDir, ROLLOUT_PARSE_CACHE_FILENAME))).toString(),
  );
  expect(ROLLOUT_PARSE_CACHE_FILENAME).toBe("rollouts-v6.json.zst");
  expect(cache.version).toBe(6);
  expect(Object.keys(cache.files)).toEqual([compressed]);
  writeFileSync(compressed, Bun.zstdCompressSync(record(12345)));
  const changed = await collectRolloutEvents(options);
  expect(changed.cache.invalidations).toBe(1);
  expect(changed.events[0]?.breakdown.totalTokens).toBe(12345);
  expect(readdirSync(archives)).toEqual(["rollout-test.jsonl.zst"]);
});

test("a valid plaintext cache reads through a damaged compressed cache and rewrites compressed", async () => {
  const home = mkdtempSync(join(tmpdir(), "plaintext-rollout-cache-"));
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  mkdirSync(join(home, "archived_sessions"));
  const cacheDir = join(home, "cache");
  const compressed = join(cacheDir, ROLLOUT_PARSE_CACHE_FILENAME);
  const plaintext = join(cacheDir, `rollouts-v${ROLLOUT_PARSE_CACHE_VERSION}.json`);
  writeFileSync(join(sessions, "rollout-test.jsonl"), record(10));
  const options = {
    homes: [{ path: home, label: "test" }],
    timezone: "UTC",
    from: null,
    to: null,
    cacheDir,
  };
  await collectRolloutEvents(options);
  writeFileSync(plaintext, Bun.zstdDecompressSync(readFileSync(compressed)));
  writeFileSync(compressed, "broken compression");
  const migrated = await collectRolloutEvents(options);
  const warm = await collectRolloutEvents(options);
  expect(migrated.cache).toMatchObject({ hits: 1, readError: expect.any(String) });
  expect(warm.cache.hits).toBe(1);
  expect(warm.cache.readError).toBeUndefined();
  expect(warm.events[0]?.breakdown.totalTokens).toBe(10);
});

test("pre-audit rollout v6 entries are reparsed before writing the compressed v6 cache", async () => {
  const home = mkdtempSync(join(tmpdir(), "pre-audit-rollout-cache-"));
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  mkdirSync(join(home, "archived_sessions"));
  const cacheDir = join(home, "cache");
  mkdirSync(cacheDir);
  const rollout = join(sessions, "rollout-test.jsonl");
  const timestamp = "2026-10-01T00:00:00Z";
  writeFileSync(
    rollout,
    [
      JSON.stringify({ timestamp, type: "session_meta", payload: { id: "parent-thread" } }),
      record(10),
      JSON.stringify({ timestamp, type: "compacted", payload: {} }),
    ].join("\n"),
  );
  const { size, mtimeMs } = statSync(rollout);
  writeFileSync(
    join(cacheDir, "rollouts-v6.json"),
    JSON.stringify({
      version: 6,
      files: {
        [rollout]: {
          size,
          mtimeMs,
          events: [],
          timingSamples: [],
          capabilityEvents: [],
          parseErrors: [],
        },
      },
    }),
  );

  const options = {
    homes: [{ path: home, label: "test" }],
    timezone: "UTC",
    from: null,
    to: null,
    cacheDir,
  };
  const upgraded = await collectRolloutEvents(options);
  const warm = await collectRolloutEvents(options);
  expect(upgraded.cache).toMatchObject({ version: 6, hits: 0, misses: 1 });
  expect(upgraded.events[0]?.breakdown.totalTokens).toBe(10);
  expect(upgraded.auditFacts).toContainEqual(
    expect.objectContaining({ kind: "compaction", threadId: "parent-thread" }),
  );
  expect(warm.cache.hits).toBe(1);
  expect(warm.auditFacts).toEqual(upgraded.auditFacts);
});

test("corrupt compressed archives are reported as failed sources", async () => {
  const home = mkdtempSync(join(tmpdir(), "corrupt-rollouts-"));
  mkdirSync(join(home, "sessions"));
  mkdirSync(join(home, "archived_sessions"));
  writeFileSync(join(home, "archived_sessions", "rollout-bad.jsonl.zst"), "invalid zstd");
  const result = await collectRolloutEvents({
    homes: [{ path: home, label: "test" }],
    timezone: "UTC",
    from: null,
    to: null,
  });
  expect(result.coverage).toMatchObject({ status: "partial", failedFiles: 1 });
  expect(result.parseErrors).toHaveLength(1);
});
