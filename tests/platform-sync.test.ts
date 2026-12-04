import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import {
  isPlatformExportFilename,
  loadPlatformAnalytics,
  loadPlatformExports,
  mergePlatformAnalytics,
  mergePlatformSources,
  type PlatformAnalytics,
} from "../src/platform-analytics";

const NOW = new Date("2026-12-01T13:00:00Z");
const API_KEY = "fixture-admin-key";
const timestamp = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1_000;
const emptyPage = () =>
  Response.json({ object: "page", data: [], has_more: false, next_page: null });

test("merges history within a credential and keeps unscoped imports separate when several keys are configured", () => {
  const date = "2026-11-25";
  const snapshot = (amount: number, scope?: string, hour = 12): PlatformAnalytics => ({
    scope,
    from: date,
    to: date,
    available: true,
    status: "available",
    activity: [],
    issues: [],
    costs: [{ date, amount, currency: "USD" }],
    coverage: [
      {
        kind: "costs",
        source: scope ? "public" : "import",
        from: date,
        to: date,
        retrievedAt: `${date}T${hour}:00:00Z`,
      },
    ],
  });
  const first = snapshot(1, "a".repeat(20));
  const backup = snapshot(9, "b".repeat(20));
  const manual = snapshot(5);
  const recent = snapshot(2, first.scope, 13);
  const amount = (source: PlatformAnalytics | undefined) => source?.costs[0]?.amount;
  const multi = mergePlatformSources([first, backup, manual, recent]);
  expect(amount(multi.platform)).toBe(2);
  expect(multi.platformSources?.map(amount)).toEqual([9, 5]);
  const single = mergePlatformSources([first, manual, recent]);
  expect(amount(single.platform)).toBe(2);
  expect(single.platformSources).toBeUndefined();
  const failed = {
    ...first,
    available: false,
    status: "unavailable" as const,
    costs: [],
    coverage: [],
  };
  expect(amount(mergePlatformSources([failed, backup]).platform)).toBe(9);
});

test("Platform requests finish each capability before starting the next", async () => {
  const dates = [
    "2026-11-25",
    "2026-11-26",
    "2026-11-27",
    "2026-11-28",
    "2026-11-29",
    "2026-11-30",
  ];
  const starts: { capability: string; date: number }[] = [];
  const inFlight = new Set<{ capability: string; date: number }>();
  const simultaneousCapabilities: string[][] = [];
  const progressUpdates: { completed: number; total: number; active: string[] }[] = [];
  let peakRequests = 0;
  let attempts = 0;

  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "dashboard",
    costs: false,
    from: dates[0],
    to: dates[5],
    now: NOW,
    fetch: async (url) => {
      const request = {
        capability: url.searchParams.get("usage_type")!,
        date: Number(url.searchParams.get("start_time")),
      };
      starts.push(request);
      inFlight.add(request);
      peakRequests = Math.max(peakRequests, inFlight.size);
      const capabilities = new Set([...inFlight].map(({ capability }) => capability));
      if (capabilities.size > 1) simultaneousCapabilities.push([...capabilities]);
      await Bun.sleep(request.date === timestamp(dates[0]) ? 2 : 0);
      inFlight.delete(request);
      return emptyPage();
    },
    onRequestProgress: (completed, total, active) =>
      progressUpdates.push({ completed, total, active }),
    onRequestsComplete: (count) => {
      attempts = count;
    },
  });

  expect(result.status).toBe("available");
  expect(simultaneousCapabilities).toEqual([]);
  const capabilities = [...new Set(starts.map(({ capability }) => capability))];
  expect(capabilities).toHaveLength(12);
  expect(starts).toEqual(
    capabilities.flatMap((capability) =>
      dates.map((date) => ({ capability, date: timestamp(date) })),
    ),
  );
  expect(peakRequests).toBe(4);
  expect(attempts).toBe(72);
  expect(progressUpdates.every(({ active }) => new Set(active).size <= 1)).toBe(true);
  expect(progressUpdates.at(-1)).toEqual({ completed: 72, total: 72, active: [] });
});

test("Platform progress counts cached days before fetching gaps, including multi-day Costs windows", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "platform-progress-"));
  const options = { apiKey: API_KEY, source: "public" as const, activity: false, cacheDir, now: NOW };
  try {
    for (const date of ["2026-11-27", "2026-11-29", "2026-12-01"]) {
      await loadPlatformAnalytics({ ...options, from: date, to: date, fetch: async () => emptyPage() });
    }

    const progress: Array<[number, number]> = [];
    const starts: number[] = [];
    let attempts = 0;
    await loadPlatformAnalytics({
      ...options,
      from: "2026-11-25",
      to: "2026-12-01",
      fetch: async (url) => {
        starts.push(Number(url.searchParams.get("start_time")));
        return emptyPage();
      },
      onRequestProgress: (completed, total) => progress.push([completed, total]),
      onRequestsComplete: (count) => { attempts = count; },
    });

    expect(progress[0]).toEqual([2, 7]);
    expect(progress.at(-1)).toEqual([7, 7]);
    expect(progress.every(([, total]) => total === 7)).toBe(true);
    expect(progress.slice(1).map(([done], index) => done - progress[index][0]).filter(Boolean).sort()).toEqual([1, 1, 1, 2]);
    expect(starts).toEqual(["2026-11-25", "2026-11-28", "2026-11-30", "2026-12-01"].map(timestamp));
    expect(attempts).toBe(4);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("the public lookback error clips a cross-boundary Costs request and preserves the unavailable dates", async () => {
  const starts: number[] = [];
  const earliest = "2025-12-01";
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "public",
    activity: false,
    from: "2025-11-29",
    to: "2025-12-03",
    now: NOW,
    fetch: async (url) => {
      const start = Number(url.searchParams.get("start_time"));
      starts.push(start);
      if (start < timestamp(earliest)) {
        return Response.json(
          {
            error: {
              code: "reporting_lookback_exceeded",
              message: `Private payload. Earliest supported start date: ${earliest} (UTC).`,
            },
          },
          { status: 400 },
        );
      }
      return Response.json({
        object: "page",
        data: [{ start_time: start, results: [{ amount: { value: 3, currency: "usd" } }] }],
        has_more: false,
        next_page: null,
      });
    },
  });
  expect(starts).toEqual([timestamp("2025-11-29"), timestamp(earliest)]);
  expect(result.status).toBe("partial");
  expect(result.coverage).toEqual([
    expect.objectContaining({ kind: "costs", source: "public", from: earliest, to: "2025-12-03" }),
  ]);
  expect(result.issues).toEqual([
    expect.objectContaining({ kind: "costs", code: "date", from: "2025-11-29", to: "2025-11-30" }),
  ]);
  expect(result.issues[0].message).toContain(earliest);
  expect(JSON.stringify(result)).not.toContain("Private payload");
  expect(result.costs).toEqual([{ date: earliest, amount: 3, currency: "USD" }]);
});

test("one denied public capability does not block the rest of organization Activity", async () => {
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "public",
    from: "2026-11-29",
    to: "2026-11-30",
    now: NOW,
    fetch: async (url) =>
      url.pathname.endsWith("/decisions") ? new Response(null, { status: 403 }) : emptyPage(),
  });
  expect(result.status).toBe("partial");
  expect(result.coverage).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "costs",
        source: "public",
        from: "2026-11-29",
        to: "2026-11-30",
      }),
      expect.objectContaining({
        capability: "completions",
        source: "public",
        from: "2026-11-29",
        to: "2026-11-30",
      }),
      expect.objectContaining({
        capability: "embeddings",
        source: "public",
        from: "2026-11-29",
        to: "2026-11-30",
      }),
    ]),
  );
  expect(result.coverage.some(({ capability }) => capability === "decisions")).toBe(false);
  expect(result.issues).toContainEqual(
    expect.objectContaining({
      code: "authorization",
      capability: "decisions",
      from: "2026-11-29",
      to: "2026-11-30",
    }),
  );
});

test("a public credential rejection suppresses requests across later capability groups", async () => {
  const requests: string[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "public",
    from: "2026-11-25",
    to: "2026-11-30",
    now: NOW,
    fetch: async (url) => {
      requests.push(url.pathname);
      return new Response(null, { status: 401 });
    },
  });

  expect(requests).toEqual(["/v1/organization/costs"]);
  expect(result.status).toBe("unavailable");
  expect(result.issues).toContainEqual(
    expect.objectContaining({
      kind: "costs",
      code: "authorization",
      from: "2026-11-25",
      to: "2026-11-30",
    }),
  );
  expect(result.issues).toContainEqual(
    expect.objectContaining({
      capability: "images",
      code: "authorization",
      from: "2026-11-25",
      to: "2026-11-30",
    }),
  );
});

test("merges old and current authorization wording without duplicating a denial", async () => {
  const failed = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "public",
    activity: false,
    from: "2026-11-29",
    to: "2026-11-30",
    now: NOW,
    fetch: async () => new Response(null, { status: 401 }),
  });
  const saved = {
    ...failed,
    issues: failed.issues.map((issue) => ({
      ...issue,
      message:
        "Organization analytics request was denied (HTTP 401). The public organization API requires an Admin API key.",
    })),
  };
  const merged = mergePlatformAnalytics([failed, saved]);
  expect(merged?.status).toBe("unavailable");
  expect(merged?.issues).toEqual([
    expect.objectContaining({
      source: "public",
      code: "authorization",
      from: "2026-11-29",
      to: "2026-11-30",
      message: expect.stringContaining("Check OPENAI_ADMIN_KEY"),
    }),
  ]);
});

test("auto falls back to public coverage when the private dashboard export changes shape", async () => {
  const requests: string[] = [];
  const result = await loadPlatformAnalytics({
    apiKey: API_KEY,
    source: "auto",
    activity: false,
    from: "2026-11-30",
    to: "2026-11-30",
    now: NOW,
    fetch: async (url) => {
      requests.push(url.pathname);
      return url.pathname.includes("/dashboard/")
        ? Response.json({ unsupportedShape: true })
        : emptyPage();
    },
  });
  expect(requests).toEqual(["/v1/dashboard/organization/costs/export", "/v1/organization/costs"]);
  expect(result.status).toBe("available");
  expect(result.coverage).toEqual([expect.objectContaining({ kind: "costs", source: "public" })]);
  expect(result.costs).toEqual([]);
});

test("discovery accepts dated Platform export names and explicit imports can identify a renamed payload", async () => {
  expect(isPlatformExportFilename("completions_usage_2026-11-01_2026-11-30.json")).toBe(true);
  expect(isPlatformExportFilename("cost_2026-11-01_2026-11-30.json")).toBe(true);
  expect(isPlatformExportFilename("cost_2026-11-31_2026-12-01.json")).toBe(false);
  expect(isPlatformExportFilename("completions_usage_2026-11-30_2026-11-01.json")).toBe(false);
  expect(isPlatformExportFilename("renamed.json")).toBe(false);

  const directory = mkdtempSync(join(tmpdir(), "codex-platform-discovery-"));
  try {
    const path = join(directory, "renamed.json");
    writeFileSync(
      path,
      JSON.stringify({
        data: [
          {
            start_time: timestamp("2026-11-30"),
            results: [{ object: "organization.usage.file_search_calls.result", num_requests: 7 }],
          },
        ],
      }),
    );
    const result = await loadPlatformExports([path]);
    expect(result.status).toBe("available");
    expect(result.activity).toEqual([
      expect.objectContaining({ capability: "file_searches", metrics: { num_requests: 7 } }),
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
