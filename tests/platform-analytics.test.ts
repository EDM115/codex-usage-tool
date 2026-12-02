import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import {
  isPlatformAnalytics,
  loadPlatformAnalytics,
  loadPlatformExports,
  mergePlatformAnalytics,
  PLATFORM_CAPABILITIES,
} from "../src/platform-analytics";
import { loadUsageDatasets } from "../src/usage-json";

const API_KEY = "fixture-platform-key";
const EARLY = "2026-10-25";
const DAY = "2026-11-25";
const TODAY = "2026-11-26";
const NOW = new Date(`${TODAY}T13:45:00.000Z`);
const directories: string[] = [];

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "codex-platform-analytics-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function timestamp(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) / 1_000;
}

function page(data: unknown[], nextPage: string | null = null): Response {
  return Response.json({ object: "page", data, has_more: nextPage !== null, next_page: nextPage });
}

test("dashboard activity uses 12 capabilities and one UTC day with all completion groupings", async () => {
  const requests: URL[] = [];
  const attempts: number[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "dashboard",
    costs: false,
    from: DAY,
    to: DAY,
    now: NOW,
    fetch: async (url, init) => {
      requests.push(url);
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${API_KEY}` });
      if (url.searchParams.get("usage_type") !== "completions") return page([]);
      const start = timestamp(DAY);
      return page([
        {
          start_time: start,
          results: [
            {
              input_tokens: 100,
              input_cached_tokens: 20,
              num_model_requests: 1,
              project_id: "proj_fixture",
              user_id: "user-fixture",
              api_key_id: "key-fixture",
              model: "ft:gpt-4:org-fixture:private:model",
              batch: false,
              service_tier: "default",
              api_source: "unlabeled",
            },
          ],
        },
        {
          start_time: start + 60,
          results: [
            {
              input_tokens: 30,
              num_model_requests: 1,
              project_id: "proj_fixture",
              user_id: "user-fixture",
              api_key_id: "key-fixture",
              model: "ft:gpt-4:org-fixture:private:model",
              batch: false,
              service_tier: "default",
              api_source: "unlabeled",
            },
          ],
        },
        {
          start_time: start + 120,
          results: [
            {
              input_tokens: -10,
              output_tokens: -5,
              num_model_requests: -1,
              project_id: "proj_fixture",
              user_id: "user-fixture",
              api_key_id: "key-fixture",
              model: "ft:gpt-4:org-fixture:private:model",
              batch: false,
              service_tier: "default",
              api_source: "unlabeled",
            },
          ],
        },
      ]);
    },
    onRequestsComplete: (count) => attempts.push(count),
  });
  expect(result.status).toBe("available");
  expect(attempts).toEqual([12]);
  expect(requests.map((url) => url.searchParams.get("usage_type")).sort()).toEqual(
    [...PLATFORM_CAPABILITIES].sort(),
  );
  expect(
    requests.every(
      (url) =>
        url.host === "api.openai.com" &&
        url.pathname === "/v1/dashboard/organization/usage/export" &&
        url.searchParams.get("start_time") === String(timestamp(DAY)) &&
        url.searchParams.get("end_time") === String(timestamp(TODAY)) &&
        url.searchParams.get("bucket_width") === "1m" &&
        url.searchParams.get("file_format") === "json",
    ),
  ).toBe(true);
  expect(
    requests
      .find((url) => url.searchParams.get("usage_type") === "completions")
      ?.searchParams.getAll("group_by[]"),
  ).toEqual([
    "project_id",
    "user_id",
    "api_key_id",
    "model",
    "batch",
    "service_tier",
    "api_source",
  ]);
  expect(
    requests.every(
      (url) =>
        !["organization_id", "project_ids", "user_ids", "api_key_ids"].some((key) =>
          url.searchParams.has(key),
        ),
    ),
  ).toBe(true);
  const metrics: Record<string, number>[] = [
    { input_tokens: 100, input_cached_tokens: 20, num_model_requests: 1 },
    { input_tokens: 30, num_model_requests: 1 },
    { input_tokens: -10, output_tokens: -5, num_model_requests: -1 },
  ];
  expect(result.activity).toEqual(
    metrics.map((values) => ({
      date: DAY,
      capability: "completions",
      dimensions: {
        project: expect.stringMatching(/^[0-9a-f]{20}$/),
        user: expect.stringMatching(/^[0-9a-f]{20}$/),
        apiKey: expect.stringMatching(/^[0-9a-f]{20}$/),
        model: expect.stringMatching(/^ft:gpt-4:[0-9a-f]{20}$/),
        batch: false,
        serviceTier: "default",
        apiSource: "unlabeled",
      },
      metrics: values,
    })),
  );
  expect(isPlatformAnalytics(JSON.parse(JSON.stringify(result)))).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(
    /proj_fixture|user-fixture|key-fixture|org-fixture|private|fixture-platform-key/,
  );
});

test("dashboard costs use ungrouped 31-day chunks with an independent current day", async () => {
  const requests: URL[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "dashboard",
    activity: false,
    from: EARLY,
    to: TODAY,
    now: NOW,
    fetch: async (url) => {
      requests.push(url);
      return page([]);
    },
  });
  expect(result.status).toBe("available");
  expect(requests).toHaveLength(3);
  const windows = requests.map((url) => [
    Number(url.searchParams.get("start_time")),
    Number(url.searchParams.get("end_time")),
  ]);
  expect(windows).toEqual([
    [timestamp(EARLY), timestamp(DAY)],
    [timestamp(DAY), timestamp(TODAY)],
    [timestamp(TODAY), timestamp("2026-11-27")],
  ]);
  expect(
    requests.every(
      (url) =>
        url.pathname === "/v1/dashboard/organization/costs/export" &&
        url.searchParams.get("bucket_width") === "1d" &&
        url.searchParams.get("file_format") === "json" &&
        !url.searchParams.has("group_by[]") &&
        !url.searchParams.has("group_by") &&
        !url.searchParams.has("usage_type"),
    ),
  ).toBe(true);
  expect(result.coverage).toEqual([
    { kind: "costs", source: "dashboard", from: EARLY, to: DAY, retrievedAt: NOW.toISOString() },
    {
      kind: "costs",
      source: "dashboard",
      from: TODAY,
      to: TODAY,
      retrievedAt: NOW.toISOString(),
      provisional: true,
    },
  ]);
});

test("auto falls back after dashboard authorization denial and handles public usage paging", async () => {
  const requests: URL[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    from: DAY,
    to: DAY,
    now: NOW,
    fetch: async (url) => {
      requests.push(url);
      if (url.pathname.includes("/dashboard/"))
        return Response.json(
          { error: "contains private fixture organization data" },
          { status: 403 },
        );
      const start = timestamp(DAY);
      if (url.pathname.endsWith("/completions")) {
        return url.searchParams.has("page")
          ? page([{ start_time: start + 60, results: [{ input_tokens: 5 }] }])
          : page([{ start_time: start, results: [{ input_tokens: 6 }] }], "opaque-cursor");
      }
      if (url.pathname.endsWith("/costs"))
        return page([
          { start_time: start, results: [{ amount: { value: 2.5, currency: "usd" } }] },
        ]);
      return page([]);
    },
  });
  const completions = requests.filter((url) => url.pathname.endsWith("/usage/completions"));
  expect(completions).toHaveLength(2);
  expect(completions[0].searchParams.getAll("group_by")).toEqual([
    "project_id",
    "user_id",
    "api_key_id",
    "model",
    "batch",
    "service_tier",
    "api_source",
  ]);
  expect(completions[0].searchParams.get("limit")).toBe("1440");
  expect(completions[1].searchParams.get("page")).toBe("opaque-cursor");
  expect(requests.map((url) => url.pathname)).toContain("/v1/organization/usage/file_search_calls");
  expect(requests.map((url) => url.pathname)).toContain("/v1/organization/usage/web_search_calls");
  expect(requests.map((url) => url.pathname)).not.toContain(
    "/v1/organization/usage/hosted_containers",
  );
  expect(result.status).toBe("partial");
  expect(result.issues).toEqual([
    expect.objectContaining({
      capability: "hosted_containers",
      code: "unsupported",
      source: "public",
    }),
  ]);
  expect(result.activity[0].metrics.input_tokens).toBe(11);
  expect(result.costs).toEqual([{ date: DAY, amount: 2.5, currency: "USD" }]);
  expect(JSON.stringify(result)).not.toContain("contains private fixture");
});

test("unsupported dashboard groupings switch only the affected activity capability", async () => {
  const publicRequests: string[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    costs: false,
    from: DAY,
    to: DAY,
    now: NOW,
    fetch: async (url) => {
      if (url.searchParams.get("usage_type") === "file_searches") {
        return Response.json({ error: { param: "group_by[3]" } }, { status: 400 });
      }
      if (!url.pathname.includes("/dashboard/")) publicRequests.push(url.pathname);
      return page([]);
    },
  });
  expect(result.status).toBe("available");
  expect(publicRequests).toEqual(["/v1/organization/usage/file_search_calls"]);
  expect(result.coverage.find((row) => row.capability === "file_searches")?.source).toBe("public");
  expect(result.coverage.find((row) => row.capability === "web_searches")?.source).toBe(
    "dashboard",
  );
});

test("the compressed cache is key and source scoped and refreshes the mutable UTC day", async () => {
  const cacheDir = scratch();
  const requests: URL[] = [];
  let cost = 1;
  const options = {
    apiKey: API_KEY,
    cacheDir,
    source: "public" as const,
    activity: false,
    from: DAY,
    to: TODAY,
    now: NOW,
    fetch: async (url: URL) => {
      requests.push(url);
      return page([
        {
          start_time: Number(url.searchParams.get("start_time")),
          results: [{ amount: { value: cost, currency: "usd" } }],
        },
      ]);
    },
  };
  await loadPlatformAnalytics(options);
  const fingerprint = createHash("sha256").update(API_KEY).digest("hex");
  const compressed = readFileSync(
    join(cacheDir, "platform-analytics-v1", fingerprint, "public", "costs", `${DAY}.json.zst`),
  );
  expect([...compressed.subarray(0, 4)]).toEqual([0x28, 0xb5, 0x2f, 0xfd]);
  expect(new TextDecoder().decode(Bun.zstdDecompressSync(compressed))).not.toContain(API_KEY);

  requests.length = 0;
  cost = 2;
  const refreshed = await loadPlatformAnalytics(options);
  expect(requests.map((url) => url.searchParams.get("start_time"))).toEqual([
    String(timestamp(TODAY)),
  ]);
  expect(requests[0].searchParams.get("end_time")).toBe(String(NOW.getTime() / 1_000));
  expect(refreshed.costs).toEqual([
    { date: DAY, amount: 1, currency: "USD" },
    { date: TODAY, amount: 2, currency: "USD" },
  ]);
  const failure = await loadPlatformAnalytics({
    ...options,
    fetch: async () => Response.json({ error: API_KEY }, { status: 400 }),
  });
  expect(failure.status).toBe("partial");
  expect(failure.costs).toEqual(refreshed.costs);
  expect(JSON.stringify(failure)).not.toContain(API_KEY);

  requests.length = 0;
  const tomorrow = new Date("2026-11-27T13:45:00.000Z");
  await loadPlatformAnalytics({ ...options, now: tomorrow });
  expect(requests.map((url) => url.searchParams.get("start_time"))).toEqual([
    String(timestamp(TODAY)),
  ]);
  requests.length = 0;
  await loadPlatformAnalytics({ ...options, now: tomorrow });
  expect(requests).toHaveLength(0);
  await loadPlatformAnalytics({ ...options, apiKey: "another-fixture-key", now: tomorrow });
  await loadPlatformAnalytics({ ...options, source: "dashboard", now: tomorrow });
  expect(requests).toHaveLength(2);
});

test("JSON exports merge overlapping UTC windows without doubling totals or exposing IDs", async () => {
  const root = scratch();
  const usage = join(root, `completions_usage_${DAY}_${DAY}.json`);
  const cost = join(root, `cost_${DAY}_${DAY}.json`);
  const unknown = join(root, "org-fixture-secret.json");
  writeFileSync(
    usage,
    JSON.stringify([{ Date: DAY, "Input Tokens": "64", "Project ID": "proj_fixture" }]),
  );
  writeFileSync(
    cost,
    JSON.stringify({
      data: [
        {
          start_time: timestamp(DAY),
          results: [
            { amount: { value: 7, currency: "usd" }, project_id: "proj_fixture" },
            { amount: { value: 10, currency: "usd" } },
            { amount: { value: 10, currency: "usd" } },
          ],
        },
      ],
    }),
  );
  const result = await loadPlatformExports([usage, usage, cost, cost, unknown]);
  expect(result.status).toBe("partial");
  expect(result.costs).toEqual([{ date: DAY, amount: 10, currency: "USD" }]);
  expect(result.activity).toHaveLength(1);
  expect(result.activity[0].metrics).toEqual({ input_tokens: 64 });
  expect(result.coverage.map(({ source }) => source)).toEqual(["import", "import"]);
  expect(result.issues[0].code).toBe("import");
  expect(JSON.stringify(result)).not.toMatch(/proj_fixture|org-fixture-secret/);
});

test("portable Platform snapshots deduplicate covered UTC days and only fill same-scope or explicit import gaps", async () => {
  const root = scratch();
  const imported = join(root, `cost_${EARLY}_${DAY}.json`);
  writeFileSync(
    imported,
    JSON.stringify({
      data: [
        { start_time: timestamp(EARLY), results: [{ amount: { value: 3, currency: "usd" } }] },
        { start_time: timestamp(DAY), results: [{ amount: { value: 5, currency: "usd" } }] },
      ],
    }),
  );
  const manual = await loadPlatformExports([imported]);
  const synced = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "public",
    activity: false,
    from: DAY,
    to: DAY,
    now: NOW,
    fetch: async () =>
      page([{ start_time: timestamp(DAY), results: [{ amount: { value: -7, currency: "usd" } }] }]),
  });
  const anotherKey = await loadPlatformAnalytics({
    apiKey: "another-fixture-key",
    source: "public",
    activity: false,
    from: TODAY,
    to: TODAY,
    now: NOW,
    fetch: async () =>
      page([
        { start_time: timestamp(TODAY), results: [{ amount: { value: 11, currency: "usd" } }] },
      ]),
  });
  const result = mergePlatformAnalytics([synced, anotherKey, manual, synced])!;
  expect(result.scope).toMatch(/^[a-f0-9]{20}$/);
  expect(result.scope).not.toBe(anotherKey.scope);
  expect(result.costs).toEqual([
    { date: EARLY, amount: 3, currency: "USD" },
    { date: DAY, amount: -7, currency: "USD" },
  ]);
  expect(result.to).toBe(DAY);
  expect(isPlatformAnalytics(result)).toBe(true);
  expect(isPlatformAnalytics({ ...result, scope: API_KEY })).toBe(false);
  expect(mergePlatformAnalytics([result], DAY, DAY)?.costs).toEqual([
    { date: DAY, amount: -7, currency: "USD" },
  ]);
});

test("the CLI imports Platform-only exports and reuses them from its portable output", () => {
  const root = scratch();
  const activity = join(root, `completions_usage_${DAY}_${DAY}.json`);
  const cost = join(root, `cost_${DAY}_${DAY}.json`);
  writeFileSync(
    activity,
    JSON.stringify({
      data: [
        {
          start_time: timestamp(DAY),
          results: [
            {
              num_model_requests: 2,
              input_tokens: 40,
              output_tokens: 10,
              api_key_id: "key-fixture",
            },
          ],
        },
      ],
    }),
  );
  writeFileSync(
    cost,
    JSON.stringify({
      data: [
        { start_time: timestamp(DAY), results: [{ amount: { value: -0.02, currency: "usd" } }] },
      ],
    }),
  );
  const args = [
    process.execPath,
    "src/cli.ts",
    "generate",
    "--no-auto-discovery",
    "--no-api",
    "--pricing-source",
    "bundled",
    "--no-png",
    "--sections",
    "platform",
    "--out",
    root,
  ];
  for (const extra of [["--platform-json", activity, "--platform-json", cost], []]) {
    const result = Bun.spawnSync([...args, ...extra], { stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const [dataset] = loadUsageDatasets([join(root, "usage-data.json")]);
    expect(dataset.platform?.costs).toEqual([{ date: DAY, currency: "USD", amount: -0.02 }]);
    expect(dataset.platform?.activity[0].metrics).toEqual({
      num_model_requests: 2,
      input_tokens: 40,
      output_tokens: 10,
    });
    expect(dataset.summary.estimatedCostUsd).toBe(0);
    const svg = readFileSync(join(root, "platform-cost-usd.svg"), "utf8");
    expect(svg).toContain("-0.02 USD");
    expect(readFileSync(join(root, "usage-report.html"), "utf8")).not.toContain("key-fixture");
  }
});
