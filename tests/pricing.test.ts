import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs } from "../src/cli";
import {
  createModelCatalog,
  pricingAt,
  primaryModelAt,
  resolveModelAt,
} from "../src/model-catalog";
import { estimateBreakdownCost, estimateCacheSavingsUsd, loadPricing } from "../src/pricing";
import { OPENAI_PRICING_MARKDOWN_CACHE } from "../src/openai-pricing-cache";
import type { PricingTier, TokenBreakdown } from "../src/types";

const OPENAI_PRICING_FIXTURE = `
<TextTokenPricingTables
  tier="standard"
  rows={[
    ["gpt-5.5 (<272K context length)", 5, 0.5, "-", 30],
    ["gpt-5.4", 2.5, 0.25, "-", 15],
    ["gpt-5.1", 1.25, 0.125, "-", 10]
  ]}
/>
<TextTokenPricingTables
  tier="batch"
  rows={[
    ["gpt-5.5", 2.5, 0.25, "-", 15]
  ]}
/>
<TextTokenPricingTables
  tier="flex"
  rows={[
    ["gpt-5.5", 1, 0.1, "-", 6]
  ]}
/>
<TextTokenPricingTables
  tier="priority"
  rows={[
    ["gpt-5.5", 12.5, 1.25, "-", 75],
    ["gpt-5.4", 5, 0.5, "-", 30],
    ["gpt-5.1", 2.5, 0.25, "-", 20]
  ]}
/>
`;

const OPENAI_MARKDOWN_TABLE_PRICING_FIXTURE = `
### Standard pricing data

| Model | Short context input | Short context cached input | Short context cache writes | Short context output | Long context input | Long context cached input | Long context cache writes | Long context output |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-table-layout | $7.00 | $0.70 | $8.75 | $42.00 | $14.00 | $1.40 | $17.50 | $63.00 |

### Batch pricing data

| Model | Short context input | Short context cached input | Short context cache writes | Short context output | Long context input | Long context cached input | Long context cache writes | Long context output |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-table-layout | $3.50 | $0.35 | $4.375 | $21.00 | $7.00 | $0.70 | $8.75 | $31.50 |

### Fast pricing data

| Model | Short context input | Short context cached input | Short context cache writes | Short context output |
| --- | --- | --- | --- | --- |
| gpt-table-layout | $14.00 | $1.40 | $17.50 | $84.00 |

Cyber models

### Grouped Pricing Table data

| Model | Short context input | Short context cached input | Short context cache writes | Short context output | Long context input | Long context cached input | Long context cache writes | Long context output |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-cyber | $12.50 | $1.25 | $15.625 | $75.00 | - | - | - | - |
`;

const MODELS_DEV_FIXTURE = {
  openai: {
    models: {
      "gpt-5.1-codex": {
        cost: { input: 100, cache_read: 10, output: 100 },
      },
      "gpt-5.3-codex": {
        cost: { input: 1.75, cache_read: 0.175, output: 14 },
      },
      "gpt-5.5": {
        cost: { input: 999, cache_read: 99, output: 999 },
      },
    },
  },
};

const ONE_MILLION_INPUT_AND_OUTPUT: TokenBreakdown = {
  totalTokens: 2_000_000,
  inputTokens: 1_000_000,
  cachedInputTokens: 0,
  outputTokens: 1_000_000,
  reasoningOutputTokens: 0,
};

async function loadFixture(openAiMarkdown = OPENAI_PRICING_FIXTURE, effectiveDate?: string) {
  const fetcher = async (input: string | URL | Request) => {
    const url = String(input);

    if (url.includes("developers.openai.com")) {
      return new Response(openAiMarkdown, { status: 200 });
    }

    if (url.includes("models.dev")) {
      return Response.json(MODELS_DEV_FIXTURE);
    }

    return new Response("not found", { status: 404 });
  };

  return loadPricing({ source: "openai", fetcher: fetcher as typeof fetch, effectiveDate });
}

function estimate(
  pricing: Awaited<ReturnType<typeof loadPricing>>,
  model: string,
  serviceTier?: string,
  breakdown = ONE_MILLION_INPUT_AND_OUTPUT,
  modelContextWindow?: number,
  date = "9999-12-31",
) {
  return estimateBreakdownCost(breakdown, model, pricing.catalog, "gpt-5.6-sol", {
    date,
    serviceTier,
    modelContextWindow,
  });
}

test("model defaults, aliases and bundled prices change only on their effective dates", async () => {
  const pricing = await loadPricing({ source: "bundled" });

  expect(primaryModelAt(pricing.catalog, "2026-07-08")).toBe("gpt-5.5");
  expect(primaryModelAt(pricing.catalog, "2026-07-09")).toBe("gpt-5.6-sol");
  expect(primaryModelAt(pricing.catalog, "2026-09-02")).toBe("gpt-5.6-sol");
  expect(primaryModelAt(pricing.catalog, "2026-09-03")).toBe("gpt-6-astra");
  expect(primaryModelAt(pricing.catalog, "2026-11-16")).toBe("gpt-6-astra");
  expect(primaryModelAt(pricing.catalog, "2026-11-17")).toBe("gpt-6.2-sol");
  expect(pricingAt(pricing.catalog, "gpt-6-astra", "2026-09-02")).toBeUndefined();
  expect(pricingAt(pricing.catalog, "gpt-6-astra", "2026-09-03")?.inputPerMillion).toBe(10);
  expect(resolveModelAt(pricing.catalog, "guardian", "2026-07-29")).toBe("gpt-5.4");
  expect(resolveModelAt(pricing.catalog, "guardian", "2026-07-30")).toBe("gpt-5.6-luna");
  expect(
    estimate(
      pricing,
      "gpt-5.6-terra",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-29",
    ),
  ).toBeCloseTo(17.5);
  expect(
    estimate(
      pricing,
      "gpt-5.6-terra",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-30",
    ),
  ).toBeCloseTo(14);
  expect(
    estimate(
      pricing,
      "gpt-5.6-luna",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-29",
    ),
  ).toBeCloseTo(7);
  expect(
    estimate(
      pricing,
      "gpt-5.6-luna",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-30",
    ),
  ).toBeCloseTo(1.4);
  expect(
    estimate(
      pricing,
      "gpt-6-astra",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-09-03",
    ),
  ).toBeCloseTo(60);
});

test("GPT-5.6 Sol's launch rates give way to the August 21 promotion", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  expect(
    estimate(pricing, "gpt-5.6-sol", "standard", undefined, undefined, "2026-08-20"),
  ).toBeCloseTo(35);
  expect(
    estimate(pricing, "gpt-5.6-sol", "standard", undefined, undefined, "2026-08-21"),
  ).toBeCloseTo(24);
});

test("GPT-5.6 Sol list prices start on December 2 with all four published tiers", async () => {
  const model = "gpt-5.6-sol";
  const rates = ([
    inputPerMillion,
    outputPerMillion,
    cachedInputPerMillion,
    cacheWritePerMillion,
    cacheWrite12hPerMillion,
  ]: readonly number[]) => ({
    inputPerMillion,
    outputPerMillion,
    cachedInputPerMillion,
    cacheWritePerMillion,
    cacheWrite12hPerMillion,
  });
  const expected = {
    standard: {
      before: [
        [4, 20, 0.4, 5, 10],
        [8, 30, 0.8, 10, 20],
      ],
      after: [
        [5, 30, 0.5, 6.25, 12.5],
        [10, 45, 1, 12.5, 25],
      ],
    },
    batch: {
      before: [
        [2, 10, 0.2, 2.5, 5],
        [4, 15, 0.4, 5, 10],
      ],
      after: [
        [2.5, 15, 0.25, 3.125, 6.25],
        [5, 22.5, 0.5, 6.25, 12.5],
      ],
    },
    flex: {
      before: [
        [2, 10, 0.2, 2.5, 5],
        [4, 15, 0.4, 5, 10],
      ],
      after: [
        [2.5, 15, 0.25, 3.125, 6.25],
        [5, 22.5, 0.5, 6.25, 12.5],
      ],
    },
    priority: {
      before: [
        [8, 40, 0.8, 10, 20],
        [16, 60, 1.6, 20, 40],
      ],
      after: [
        [10, 60, 1, 12.5, 25],
        [20, 90, 2, 25, 50],
      ],
    },
  } as const;
  const catalogs = await Promise.all([
    loadPricing({ source: "bundled" }),
    loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-01"),
    loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-02"),
  ]);
  for (const { catalog } of catalogs) {
    const before = pricingAt(catalog, model, "2026-12-01");
    const after = pricingAt(catalog, model, "2026-12-02");
    expect(before?.effectiveFrom).toBe("2026-10-20");
    expect(after?.effectiveFrom).toBe("2026-12-02");
    for (const [
      tier,
      {
        before: [oldShort, oldLong],
        after: [newShort, newLong],
      },
    ] of Object.entries(expected)) {
      expect(before?.tiers?.[tier as PricingTier]).toEqual({
        short: rates(oldShort),
        long: rates(oldLong),
      });
      expect(after?.tiers?.[tier as PricingTier]).toEqual({
        short: rates(newShort),
        long: rates(newLong),
      });
    }
    expect(
      pricingAt(catalog, model, "2026-10-19")?.tiers?.priority?.long?.cacheWrite12hPerMillion,
    ).toBeUndefined();
    expect(
      pricingAt(catalog, model, "2026-10-20")?.tiers?.priority?.long?.cacheWrite12hPerMillion,
    ).toBe(40);
  }
});

test("a changed live price starts on the fetch date without repricing earlier usage", async () => {
  const changedMarkdown = OPENAI_PRICING_FIXTURE.replace(
    '["gpt-5.4", 2.5, 0.25, "-", 15],',
    '["gpt-5.4", 7, 0.7, "-", 42],',
  ).replace('["gpt-5.4", 5, 0.5, "-", 30],', '["gpt-5.4", 14, 1.4, "-", 84],');
  const fetcher = async (input: string | URL | Request) => {
    const url = String(input);

    if (url.includes("developers.openai.com")) {
      return new Response(changedMarkdown, { status: 200 });
    }

    if (url.includes("models.dev")) {
      return Response.json(MODELS_DEV_FIXTURE);
    }

    return new Response("not found", { status: 404 });
  };
  const pricing = await loadPricing({
    source: "openai",
    fetcher: fetcher as typeof fetch,
    effectiveDate: "2026-07-31",
  });

  expect(
    estimate(pricing, "gpt-5.4", undefined, ONE_MILLION_INPUT_AND_OUTPUT, undefined, "2026-07-30"),
  ).toBeCloseTo(17.5);
  expect(
    estimate(pricing, "gpt-5.4", undefined, ONE_MILLION_INPUT_AND_OUTPUT, undefined, "2026-07-31"),
  ).toBeCloseTo(49);
});

test("bundled history preserves earlier documented GPT-4o and GPT-3.5 price periods", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  const cachedInput: TokenBreakdown = {
    totalTokens: 1_000_000,
    inputTokens: 1_000_000,
    cachedInputTokens: 1_000_000,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };

  expect(
    estimate(pricing, "gpt-4o", undefined, ONE_MILLION_INPUT_AND_OUTPUT, undefined, "2024-08-05"),
  ).toBeCloseTo(20);
  expect(
    estimate(pricing, "gpt-4o", undefined, ONE_MILLION_INPUT_AND_OUTPUT, undefined, "2024-08-06"),
  ).toBeCloseTo(12.5);
  expect(estimate(pricing, "gpt-4o", undefined, cachedInput, undefined, "2024-09-30")).toBeCloseTo(
    2.5,
  );
  expect(estimate(pricing, "gpt-4o", undefined, cachedInput, undefined, "2024-10-01")).toBeCloseTo(
    1.25,
  );
  expect(
    estimate(
      pricing,
      "gpt-3.5-turbo",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2023-03-01",
    ),
  ).toBeCloseTo(4);
  expect(
    estimate(
      pricing,
      "gpt-3.5-turbo",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2023-06-13",
    ),
  ).toBeCloseTo(3.5);
  expect(
    estimate(
      pricing,
      "gpt-3.5-turbo",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2023-11-06",
    ),
  ).toBeCloseTo(3);
  expect(
    estimate(
      pricing,
      "gpt-3.5-turbo",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2024-01-25",
    ),
  ).toBeCloseTo(2);
});

test("catalog validation rejects duplicate pricing periods instead of silently replacing one", () => {
  const period = {
    model: "gpt-test",
    effectiveFrom: "2026-01-01",
    inputPerMillion: 1,
    outputPerMillion: 2,
    source: "fixture",
  };

  expect(() =>
    createModelCatalog(
      [period, { ...period, inputPerMillion: 3 }],
      [
        {
          model: "gpt-test",
          releasedOn: "2026-01-01",
          canBePrimary: true,
          source: "fixture",
        },
      ],
      [],
    ),
  ).toThrow("Duplicate pricing definition for gpt-test on 2026-01-01");

  expect(() =>
    createModelCatalog(
      [],
      [
        {
          model: "gpt-invalid-date",
          releasedOn: "2026-02-31",
          canBePrimary: false,
          source: "fixture",
        },
      ],
      [],
    ),
  ).toThrow("Invalid release date for gpt-invalid-date");
});

test("custom pricing JSON accepts explicit effective-dated history", async () => {
  const root = join(tmpdir(), `codex-pricing-history-${crypto.randomUUID()}`);
  const path = join(root, "pricing.json");
  mkdirSync(root, { recursive: true });
  writeFileSync(
    path,
    JSON.stringify([
      {
        model: "gpt-custom",
        effectiveFrom: "2026-01-01",
        inputPerMillion: 1,
        outputPerMillion: 2,
      },
      {
        model: "gpt-custom",
        effectiveFrom: "2026-02-01",
        inputPerMillion: 3,
        outputPerMillion: 4,
      },
    ]),
  );
  const pricing = await loadPricing({
    source: "bundled",
    pricingJson: path,
    effectiveDate: "2026-03-01",
  });

  expect(
    estimate(
      pricing,
      "gpt-custom",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-01-31",
    ),
  ).toBeCloseTo(3);
  expect(
    estimate(
      pricing,
      "gpt-custom",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-02-01",
    ),
  ).toBeCloseTo(7);
});

test("OpenAI prices override models.dev and only explicit tiers select discounted rates", async () => {
  const pricing = await loadFixture();

  for (const [tier, expected] of [
    [undefined, 35],
    ["default", 35],
    ["priority", 87.5],
    ["batch", 17.5],
    ["flex", 7],
  ] as const) {
    expect(estimate(pricing, "gpt-5.5", tier)).toBeCloseTo(expected);
  }
});

test("rendered OpenAI Markdown parses Fast and Cyber tables while accepting both tier names", async () => {
  const pricing = await loadFixture(OPENAI_MARKDOWN_TABLE_PRICING_FIXTURE, "2026-08-21");
  const longRequest: TokenBreakdown = {
    totalTokens: 400_000,
    inputTokens: 300_000,
    cachedInputTokens: 0,
    outputTokens: 100_000,
    reasoningOutputTokens: 0,
  };

  expect(pricing.source).toBe(
    "bundled effective-dated history + developers.openai.com/api/docs/pricing.md current snapshot + models.dev fallback",
  );
  expect(pricing.warning).toBeUndefined();
  expect(estimate(pricing, "gpt-table-layout")).toBeCloseTo(49);
  expect(estimate(pricing, "gpt-table-layout", "batch")).toBeCloseTo(24.5);
  expect(estimate(pricing, "gpt-table-layout", "priority")).toBeCloseTo(98);
  expect(estimate(pricing, "gpt-table-layout", "fast")).toBeCloseTo(98);
  expect(estimate(pricing, "gpt-5.6-cyber")).toBeCloseTo(87.5);
  expect(estimate(pricing, "gpt-table-layout", undefined, longRequest, 1_050_000)).toBeCloseTo(
    10.5,
  );
});

test("known aliases use OpenAI prices and models.dev-only models get a 2x Priority fallback", async () => {
  const pricing = await loadFixture();

  expect(estimate(pricing, "gpt-5.1-codex")).toBeCloseTo(11.25);
  expect(estimate(pricing, "gpt-5.1-codex", "priority")).toBeCloseTo(22.5);
  expect(estimate(pricing, "gpt-5.3-codex")).toBeCloseTo(15.75);
  expect(estimate(pricing, "gpt-5.3-codex", "priority")).toBeCloseTo(31.5);
});

test("codex-auto-review follows its dated alias unless OpenAI publishes an exact row", async () => {
  const pricing = await loadFixture();

  expect(
    estimate(
      pricing,
      "codex-auto-review",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-29",
    ),
  ).toBeCloseTo(17.5);
  expect(
    estimate(
      pricing,
      "guardian",
      "priority",
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-30",
    ),
  ).toBeCloseTo(2.8);

  const exactPricing = await loadFixture(
    OPENAI_PRICING_FIXTURE.replace(
      '["gpt-5.4", 2.5, 0.25, "-", 15],',
      '["gpt-5.4", 2.5, 0.25, "-", 15],\n    ["codex-auto-review", 7, 0.7, "-", 21],',
    ).replace(
      '["gpt-5.4", 5, 0.5, "-", 30],',
      '["gpt-5.4", 5, 0.5, "-", 30],\n    ["codex-auto-review", 14, 1.4, "-", 42],',
    ),
    "2026-07-30",
  );

  expect(
    estimate(
      exactPricing,
      "codex-auto-review",
      undefined,
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-30",
    ),
  ).toBeCloseTo(28);
  expect(
    estimate(
      exactPricing,
      "codex-auto-review",
      "priority",
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-07-30",
    ),
  ).toBeCloseTo(56);
});

test("long-context prices require both a known high context limit and a request over 272K input tokens", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_FIXTURE, "2026-09-04");
  const atThreshold: TokenBreakdown = {
    totalTokens: 372_000,
    inputTokens: 272_000,
    cachedInputTokens: 100_000,
    outputTokens: 100_000,
    reasoningOutputTokens: 0,
  };
  const aboveThreshold = { ...atThreshold, totalTokens: 372_001, inputTokens: 272_001 };

  expect(estimate(pricing, "gpt-5.5", undefined, atThreshold, 1_050_000)).toBeCloseTo(3.91, 6);
  expect(estimate(pricing, "gpt-5.5", undefined, aboveThreshold)).toBeCloseTo(3.910005, 6);
  expect(estimate(pricing, "gpt-5.5", undefined, aboveThreshold, 272_000)).toBeCloseTo(3.910005, 6);
  expect(estimate(pricing, "gpt-5.5", undefined, aboveThreshold, 1_050_000)).toBeCloseTo(
    6.32001,
    6,
  );
});

test("the published snapshot preserves exact IDs and observed release dates", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-09-16");

  expect(resolveModelAt(pricing.catalog, "chat-latest", "2026-09-15")).toBe("gpt-5.6-sol");
  expect(pricingAt(pricing.catalog, "chat-latest", "2026-09-16")?.inputPerMillion).toBe(5);
  expect(pricingAt(pricing.catalog, "gpt-5-search-api", "2026-09-15")).toBeUndefined();
  expect(pricingAt(pricing.catalog, "gpt-5-search-api", "2026-09-16")?.inputPerMillion).toBe(1.25);
  expect(pricingAt(pricing.catalog, "gpt-6-luna", "2026-09-21")).toBeUndefined();
  expect(pricingAt(pricing.catalog, "gpt-6-luna", "2026-09-22")?.inputPerMillion).toBe(0.1);

  const lawBefore = pricingAt(pricing.catalog, "gpt-6-astra-law", "2026-11-16");
  const lawAfter = pricingAt(pricing.catalog, "gpt-6-astra-law", "2026-11-17");
  expect(lawBefore?.tiers?.standard?.long).toBeUndefined();
  expect(lawAfter?.tiers?.standard?.long?.outputPerMillion).toBe(75);
});

test("a successful response without text rates falls back to bundled prices", async () => {
  const pricing = await loadFixture("# Pricing\nService unavailable", "2026-12-03");

  expect(pricing.warning).toContain("using bundled cache");
  expect(pricing.warning).toContain("did not contain usable text pricing rows");
  expect(pricing.table.get("gpt-6.2-sol")).toMatchObject({
    source: "bundled OpenAI pricing cache",
    inputPerMillion: 2,
    outputPerMillion: 10,
  });
});

test("GPT-6.1 Sol has its own cached input rates from launch", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-09-28");
  const { catalog } = pricing;
  expect(pricingAt(catalog, "gpt-6.1-sol", "2026-09-28")).toBeUndefined();
  expect(
    pricingAt(catalog, "gpt-6.1-sol", "2026-09-29")?.tiers?.standard?.short.cachedInputPerMillion,
  ).toBe(0.1);
  expect(
    pricingAt(catalog, "gpt-6-sol", "2026-09-29")?.tiers?.standard?.short.cachedInputPerMillion,
  ).toBe(0.2);
  expect(resolveModelAt(catalog, "gpt-6.1-sol", "2026-09-29")).toBe("gpt-6.1-sol");
  expect(primaryModelAt(catalog, "2026-09-29")).toBe("gpt-6-astra");
});

test("Astra Ultrafast and image Batch start September 29 across bundled, live and offline catalogs", async () => {
  const offline = (async (_input: string | URL | Request): Promise<Response> => {
    throw new Error("offline");
  }) as typeof fetch;
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-09-16"),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-10-01"),
    await loadPricing({ source: "openai", fetcher: offline, effectiveDate: "2026-09-16" }),
  ];

  for (const pricing of sources) {
    const tiersBefore = pricingAt(pricing.catalog, "gpt-6-astra", "2026-09-28")?.tiers;
    expect(tiersBefore).not.toHaveProperty("ultrafast");
    expect(tiersBefore?.priority?.short.inputPerMillion).toBe(20);
    const released = pricingAt(pricing.catalog, "gpt-6-astra", "2026-09-29");
    expect(released?.effectiveFrom).toBe("2026-09-29");
    expect(released?.tiers).toHaveProperty("ultrafast", {
      short: {
        inputPerMillion: 60,
        cachedInputPerMillion: 6,
        cacheWritePerMillion: 75,
        outputPerMillion: 300,
      },
      long: {
        inputPerMillion: 120,
        cachedInputPerMillion: 12,
        cacheWritePerMillion: 150,
        outputPerMillion: 450,
      },
    });
    expect(
      estimate(
        pricing,
        "gpt-6-astra",
        "ultrafast",
        ONE_MILLION_INPUT_AND_OUTPUT,
        undefined,
        "2026-09-29",
      ),
    ).toBeCloseTo(360);
    const request = {
      ...ONE_MILLION_INPUT_AND_OUTPUT,
      totalTokens: 400_000,
      inputTokens: 300_000,
      cachedInputTokens: 100_000,
      outputTokens: 100_000,
    };
    expect(
      estimate(pricing, "gpt-6-astra", "ultrafast", request, 1_050_000, "2026-09-29"),
    ).toBeCloseTo(70.2);
    expect(
      estimateCacheSavingsUsd(request, "gpt-6-astra", pricing.catalog, undefined, {
        date: "2026-09-29",
        serviceTier: "ultrafast",
        modelContextWindow: 1_050_000,
      }),
    ).toBeCloseTo(10.8);
    for (const model of ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare"]) {
      expect(pricingAt(pricing.catalog, model, "2026-09-28")?.tiers?.batch).toBeUndefined();
      expect(pricingAt(pricing.catalog, model, "2026-09-29")?.effectiveFrom).toBe("2026-09-29");
      expect(pricingAt(pricing.catalog, model, "2026-09-29")?.tiers?.batch?.short).toEqual({
        inputPerMillion: 2.5,
        cachedInputPerMillion: 0.625,
        imageInputPerMillion: 4,
        cachedImageInputPerMillion: 1,
        cacheWritePerMillion: undefined,
        outputPerMillion: 15,
      });
      expect(
        estimate(pricing, model, "batch", ONE_MILLION_INPUT_AND_OUTPUT, undefined, "2026-09-29"),
      ).toBeCloseTo(17.5);
    }
    for (const model of ["gpt-6-sol", "gpt-6-luna", "gpt-image-2.5-sunburst"])
      expect(pricing.table.get(model)?.tiers).not.toHaveProperty("ultrafast");
  }
});

test("GPT-6.1 Sol Ultrafast starts October 8 without repricing Fast", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-10-07");
  expect(pricingAt(pricing.catalog, "gpt-6.1-sol", "2026-10-07")?.tiers?.ultrafast).toBeUndefined();
  const after = pricingAt(pricing.catalog, "gpt-6.1-sol", "2026-10-08");
  expect(after?.effectiveFrom).toBe("2026-10-08");
  expect(after?.tiers?.ultrafast?.short).toMatchObject({
    inputPerMillion: 12,
    cachedInputPerMillion: 0.6,
    cacheWritePerMillion: 15,
    outputPerMillion: 60,
  });
  for (const date of ["2026-10-07", "2026-10-08"]) {
    expect(estimate(pricing, "gpt-6.1-sol", "fast", undefined, undefined, date)).toBeCloseTo(24);
  }
});

test("Fast, Fast mode and Ultrafast tables stay separate in both supported Markdown formats", async () => {
  const rates = [2, 0.1, 2.5, 10];
  const row = (factor: number) =>
    `| gpt-tier-probe | ${rates.map((value) => `$${value * factor}`).join(" | ")} |`;
  const header =
    "| Model | Input | Cached input | Cache writes | Output |\n| --- | --- | --- | --- | --- |";
  const video =
    "Video generation models\nStandard\n### Grouped Pricing Table data\n| Model | Price per second |\n| --- | --- |\n| sora-2 | $0.10 |";
  for (const fastLabel of ["Fast", "Fast mode"]) {
    for (const generic of [false, true]) {
      const table = (label: string, factor: number) =>
        `${label}\n### ${generic ? "Grouped Pricing Table data" : `${label} pricing data`}\n${header}\n${row(factor)}`;
      const pricing = await loadFixture(
        [table("Standard", 1), table(fastLabel, 2), table("Ultrafast", 6), video].join("\n\n"),
        "2026-09-29",
      );
      expect(estimate(pricing, "gpt-tier-probe", "standard")).toBeCloseTo(12);
      expect(estimate(pricing, "gpt-tier-probe", "priority")).toBeCloseTo(24);
      expect(estimate(pricing, "gpt-tier-probe", "fast")).toBeCloseTo(24);
      expect(estimate(pricing, "gpt-tier-probe", "ultrafast")).toBeCloseTo(72);
      expect(pricing.table.has("sora-2")).toBe(false);
    }
  }
  const components = ["standard", "fast", "ultrafast"]
    .map(
      (tier, index) =>
        `<TextTokenPricingTables tier="${tier}" rows={[ ["gpt-component-probe", ${rates.map((value) => value * [1, 2, 6][index]).join(", ")}] ]} />`,
    )
    .join("\n");
  const pricing = await loadFixture(components, "2026-09-29");
  expect(estimate(pricing, "gpt-component-probe", "ultrafast")).toBeCloseTo(72);
});

test("Rosalind stays free until its billing date with bundled, live and offline pricing", async () => {
  const offline = (async (_input: string | URL | Request): Promise<Response> => {
    throw new Error("offline");
  }) as typeof fetch;
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-09-16"),
    await loadPricing({ source: "openai", fetcher: offline, effectiveDate: "2026-09-16" }),
  ];

  for (const pricing of sources) {
    expect(pricingAt(pricing.catalog, "gpt-rosalind-research", "2026-09-07")).toBeUndefined();
    for (const date of ["2026-09-08", "2026-09-16", "2026-10-04"]) {
      expect(
        estimate(
          pricing,
          "gpt-rosalind-research",
          undefined,
          ONE_MILLION_INPUT_AND_OUTPUT,
          undefined,
          date,
        ),
      ).toBe(0);
    }
    expect(
      estimate(
        pricing,
        "gpt-rosalind-research",
        undefined,
        ONE_MILLION_INPUT_AND_OUTPUT,
        undefined,
        "2026-10-05",
      ),
    ).toBeCloseTo(30);
    expect(
      pricingAt(pricing.catalog, "gpt-rosalind-research", "2026-10-05")?.cacheWritePerMillion,
    ).toBeUndefined();
  }
});

test("Rosalind Discovery keeps its own Standard tier and October 10 launch", async () => {
  const { catalog } = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-10-09");
  const model = "gpt-rosalind-discovery";
  expect(pricingAt(catalog, model, "2026-10-09")).toBeUndefined();
  const released = pricingAt(catalog, model, "2026-10-10");
  expect(released?.model).toBe(model);
  expect(Object.keys(released?.tiers ?? {})).toEqual(["standard"]);
  expect(released?.tiers?.standard?.long).toBeUndefined();
  expect(released?.tiers?.standard?.short).toMatchObject({
    inputPerMillion: 5,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 25,
  });
});

test("Life sciences grouped tables reset a preceding Fast or Ultrafast tier", async () => {
  const header = "| Model | Input | Cached input | Output |\n| --- | --- | --- | --- |";
  for (const tier of ["Fast", "Ultrafast"]) {
    const markdown = `${tier}\n### Grouped Pricing Table data\n${header}\n| gpt-tier-probe | $10 | $1 | $50 |\n\nLife sciences models\n### Grouped Pricing Table data\n${header}\n| gpt-life-sciences-probe | $5 | $0.50 | $25 |`;
    const pricing = await loadFixture(markdown, "2026-10-17");
    expect(pricing.table.get("gpt-life-sciences-probe")?.inputPerMillion).toBe(5);
    expect(Object.keys(pricing.table.get("gpt-life-sciences-probe")?.tiers ?? {})).toEqual([
      "standard",
    ]);
  }
});

test("Daybreak aliases resolve historical usage across retirement", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  for (const date of ["2026-10-27", "2026-10-28"]) {
    for (const [family, model, expected] of [
      ["red", "gpt-5.6-cyber", 87.5],
      ["blue", "gpt-5.6-sol", 24],
    ] as const) {
      for (const prefix of ["gpt-", ""]) {
        const alias = `${prefix}daybreak-${family}-latest`;
        expect(resolveModelAt(pricing.catalog, alias, date)).toBe(model);
        expect(estimate(pricing, alias, undefined, undefined, undefined, date)).toBeCloseTo(
          expected,
        );
      }
    }
  }
});

test("custom pricing preserves Rosalind's billing schedule unless it explicitly overrides Rosalind", async () => {
  const root = join(tmpdir(), `codex-pricing-billing-${crypto.randomUUID()}`);
  const path = join(root, "pricing.json");
  mkdirSync(root, { recursive: true });

  for (const model of ["gpt-5.6-sol", "gpt-rosalind-research"]) {
    writeFileSync(path, JSON.stringify([{ model, inputPerMillion: 1, outputPerMillion: 2 }]));
    const pricing = await loadPricing({
      source: "bundled",
      pricingJson: path,
      effectiveDate: "2026-09-16",
    });
    expect(
      estimate(
        pricing,
        "gpt-rosalind-research",
        undefined,
        ONE_MILLION_INPUT_AND_OUTPUT,
        undefined,
        "2026-09-16",
      ),
    ).toBe(model === "gpt-rosalind-research" ? 3 : 0);
  }
});

test("CLI defaults to OpenAI pricing and date-based model inference", () => {
  expect(parseArgs(["generate"])).toMatchObject({
    pricingSource: "openai",
    estimateModel: undefined,
  });
  expect(
    parseArgs(["generate", "--pricing-source", "bundled", "--estimate-model", "gpt-5.4"]),
  ).toMatchObject({ pricingSource: "bundled", estimateModel: "gpt-5.4" });
});

test("GPT-6.2 uses published Ultrafast rates before and after the promotion", async () => {
  const bundled = await loadPricing({ source: "bundled" });
  const livePromotion = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2027-02-28");
  const liveList = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2027-03-01");
  const early = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-16");
  const offlineList = await loadPricing({
    source: "openai",
    effectiveDate: "2027-03-01",
    fetcher: (async (_input: string | URL | Request): Promise<Response> => {
      throw new Error("offline");
    }) as typeof fetch,
  });

  for (const [model, standard, output, longWrite] of [
    ["gpt-6.2-astra", 48, 40, 40],
    ["gpt-6.2-sol", 12, 10, 10],
  ] as const) {
    for (const pricing of [bundled, livePromotion, liveList, early, offlineList]) {
      expect(pricingAt(pricing.catalog, model, "2026-11-16")).toBeUndefined();
      const launch = pricingAt(pricing.catalog, model, "2026-11-17");
      expect(launch?.effectiveFrom).toBe("2026-11-17");
      expect(Object.keys(launch?.tiers ?? {}).sort()).toEqual([
        "batch",
        "priority",
        "standard",
        "ultrafast",
      ]);
      expect(estimate(pricing, model, "ultrafast", undefined, undefined, "2027-02-28")).toBe(
        standard * 3,
      );
      expect(estimate(pricing, model, "ultrafast", undefined, undefined, "2027-03-01")).toBe(
        standard * 6,
      );
      expect(
        pricingAt(pricing.catalog, model, "2027-02-28")?.tiers?.ultrafast?.long
          ?.cacheWrite12hPerMillion,
      ).toBe(longWrite * 3);
      expect(
        pricingAt(pricing.catalog, model, "2027-03-01")?.tiers?.ultrafast?.long
          ?.cacheWrite12hPerMillion,
      ).toBe(longWrite * 6);
      expect(estimate(pricing, model, "fast", undefined, undefined, "2027-03-01")).toBe(
        standard * 2,
      );
    }
    expect(livePromotion.table.get(model)?.tiers?.ultrafast?.short.outputPerMillion).toBe(
      output * 3,
    );
    expect(liveList.table.get(model)?.tiers?.ultrafast?.short.outputPerMillion).toBe(output * 6);
    expect(offlineList.table.get(model)?.tiers?.ultrafast?.short.outputPerMillion).toBe(output * 6);
  }
});

test("December 11 models launch with Fast pricing and only GPT-6.3 Astra supports Batch", async () => {
  for (const pricing of [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-10"),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-12"),
  ]) {
    expect(primaryModelAt(pricing.catalog, "2026-12-11")).toBe("gpt-6.2-sol");
    for (const [model, input, output, cached] of [
      ["gpt-6.3-astra", 8, 40, 0.4],
      ["gpt-6.3-astra-healthcare", 8, 40, 0.4],
      ["gpt-6.1-terra-healthcare", 1, 5, 0.05],
      ["gpt-6-luna-healthcare", 0.1, 0.5, 0.01],
    ] as const) {
      expect(pricingAt(pricing.catalog, model, "2026-12-10")).toBeUndefined();
      const release = pricingAt(pricing.catalog, model, "2026-12-11");
      expect(release?.effectiveFrom).toBe("2026-12-11");
      expect(release?.model).toBe(model);
      const tiers = release?.tiers;
      expect(tiers?.standard?.short).toMatchObject({
        inputPerMillion: input,
        outputPerMillion: output,
        cachedInputPerMillion: cached,
      });
      expect(tiers?.standard?.long?.cacheWrite12hPerMillion).toBe(input * 5);
      expect(tiers?.priority?.long?.outputPerMillion).toBe(output * 3);
      if (model === "gpt-6.3-astra") {
        expect(Object.keys(tiers ?? {}).sort()).toEqual(["batch", "priority", "standard"]);
        expect(tiers?.batch?.short.inputPerMillion).toBe(4);
        expect(tiers?.batch?.long?.outputPerMillion).toBe(30);
        expect(tiers?.priority?.short.cacheWritePerMillion).toBe(20);
      } else {
        expect(Object.keys(tiers ?? {}).sort()).toEqual(["priority", "standard"]);
        expect(tiers?.priority?.short.cacheWritePerMillion).toBeUndefined();
      }
    }
  }
});

test("Healthcare configurations use their own Standard and Fast rates from the November 24 release", async () => {
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-23"),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-25"),
  ];
  for (const pricing of sources) {
    expect(primaryModelAt(pricing.catalog, "2026-11-25")).toBe("gpt-6.2-sol");
    for (const [model, input, output, cached, write30m, write12h] of [
      ["gpt-6.2-astra-healthcare", 8, 40, 0.4, 10, 20],
      ["gpt-6.2-sol-healthcare", 2, 10, 0.1, 2.5, 5],
      ["gpt-6-astra-healthcare", 10, 50, 1, undefined, undefined],
      ["gpt-6.1-sol-healthcare", 2, 10, 0.1, undefined, undefined],
    ] as const) {
      expect(pricingAt(pricing.catalog, model, "2026-11-23")).toBeUndefined();
      const release = pricingAt(pricing.catalog, model, "2026-11-24");
      expect(release?.effectiveFrom).toBe("2026-11-24");
      expect(release?.model).toBe(model);
      expect(Object.keys(release?.tiers ?? {}).sort()).toEqual(["priority", "standard"]);
      expect(release?.tiers?.standard?.short).toMatchObject({
        inputPerMillion: input,
        outputPerMillion: output,
        cachedInputPerMillion: cached,
      });
      expect(release?.tiers?.standard?.long).toMatchObject({
        inputPerMillion: input * 2,
        outputPerMillion: output * 1.5,
        cachedInputPerMillion: cached * 2,
      });
      expect(release?.tiers?.standard?.short.cacheWritePerMillion).toBe(write30m);
      expect(release?.tiers?.standard?.short.cacheWrite12hPerMillion).toBe(write12h);
      expect(release?.tiers?.standard?.long?.cacheWritePerMillion).toBe(
        write30m === undefined ? undefined : write30m * 2,
      );
      expect(release?.tiers?.standard?.long?.cacheWrite12hPerMillion).toBe(
        write12h === undefined ? undefined : write12h * 2,
      );
      expect(release?.tiers?.priority?.short).toMatchObject({
        inputPerMillion: input * 2,
        outputPerMillion: output * 2,
        cachedInputPerMillion: cached * 2,
      });
      expect(release?.tiers?.priority?.long).toMatchObject({
        inputPerMillion: input * 4,
        outputPerMillion: output * 3,
        cachedInputPerMillion: cached * 4,
      });
      expect(release?.tiers?.priority?.short.cacheWritePerMillion).toBeUndefined();
      expect(release?.tiers?.priority?.long?.cacheWrite12hPerMillion).toBeUndefined();
      expect(estimate(pricing, model, "fast", undefined, 1_050_000, "2026-11-24")).toBe(
        input * 4 + output * 3,
      );
    }
  }
});

test("GPT-6 Cyber long-context cache writes take effect on December 3", async () => {
  const model = "gpt-6-cyber";
  const catalogs = await Promise.all([
    loadPricing({ source: "bundled" }),
    loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-02"),
    loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-03"),
  ]);

  for (const { catalog } of catalogs) {
    const before = pricingAt(catalog, model, "2026-12-02");
    const after = pricingAt(catalog, model, "2026-12-03");
    expect(before?.effectiveFrom).toBe("2026-11-05");
    expect(after?.effectiveFrom).toBe("2026-12-03");

    const short = {
      inputPerMillion: 20,
      outputPerMillion: 100,
      cachedInputPerMillion: 2,
      cacheWritePerMillion: 25,
      cacheWrite12hPerMillion: 50,
    };
    const long = { inputPerMillion: 40, outputPerMillion: 150, cachedInputPerMillion: 4 };
    expect(before?.tiers?.standard).toEqual({ short, long });
    expect(after?.tiers?.standard).toEqual({
      short,
      long: { ...long, cacheWritePerMillion: 50, cacheWrite12hPerMillion: 100 },
    });
  }
});

test("split pricing tables retain official legacy rows and separate Batch and Flex tiers", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-17");
  for (const [model, input, cached, output] of [
    ["gpt-5.1", 1.25, 0.125, 10],
    ["gpt-5.4-mini", 0.75, 0.075, 4.5],
    ["gpt-4o", 2.5, 1.25, 10],
  ] as const) {
    expect(pricing.table.get(model)?.source).toBe("developers.openai.com/api/docs/pricing.md");
    expect(pricing.table.get(model)?.tiers?.standard?.short).toMatchObject({
      inputPerMillion: input,
      cachedInputPerMillion: cached,
      outputPerMillion: output,
    });
  }
  expect(pricing.table.get("gpt-5.4-mini")?.tiers?.batch?.short.outputPerMillion).toBe(2.25);
  expect(pricing.table.get("gpt-5.4-mini")?.tiers?.flex?.short.outputPerMillion).toBe(2.25);
  expect(pricing.table.get("gpt-5.4-mini")?.tiers?.priority?.short.outputPerMillion).toBe(9);
  expect(pricing.table.get("gpt-5.2-pro")?.tiers).not.toHaveProperty("flex");
  expect(pricing.table.get("gpt-6.1-sol")?.tiers?.flex?.long?.outputPerMillion).toBe(7.5);
  expect(pricing.table.get("gpt-6-astra-law")?.tiers?.standard?.short).toMatchObject({
    inputPerMillion: 10,
    cachedInputPerMillion: 1,
    outputPerMillion: 50,
  });
  expect(Object.keys(pricing.table.get("gpt-6-astra-law")?.tiers ?? {})).toEqual(["standard"]);
  expect(pricing.table.get("gpt-6-astra-law")?.tiers?.standard?.long?.outputPerMillion).toBe(75);
  for (const model of ["gpt-live-1", "sora-2", "web search", "containers"])
    expect(pricing.table.has(model)).toBe(false);
});

test("GPT-Live sessions are catalogued from release without per-token pricing", async () => {
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-18"),
  ];

  for (const pricing of sources) {
    for (const [model, date] of [
      ["gpt-live-1", "2026-09-10"],
      ["gpt-live-1.1", "2026-11-19"],
      ["gpt-live-1.2", "2026-12-18"],
    ] as const) {
      expect(pricing.catalog.models.find((entry) => entry.model === model)).toMatchObject({
        releasedOn: date,
        canBePrimary: false,
      });
      expect(pricing.table.has(model)).toBe(false);
      expect(pricingAt(pricing.catalog, model, date)).toBeUndefined();
    }
  }
});

test("Terra, Rosalind and Astra Law pricing starts on each release across bundled, live and offline sources", async () => {
  const offline = (async (_input: string | URL | Request): Promise<Response> => {
    throw new Error("offline");
  }) as typeof fetch;
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-09-16"),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-01"),
    await loadPricing({ source: "openai", fetcher: offline }),
  ];
  for (const pricing of sources) {
    for (const [model, before, released, cost] of [
      ["gpt-6.1-terra", "2026-10-25", "2026-10-26", 6],
      ["gpt-6-rosalind", "2026-10-29", "2026-10-30", 90],
      ["gpt-6-astra-law", "2026-09-16", "2026-09-17", 60],
    ] as const) {
      expect(pricingAt(pricing.catalog, model, before)).toBeUndefined();
      expect(pricingAt(pricing.catalog, model, released)?.effectiveFrom).toBe(released);
      expect(
        estimate(pricing, model, undefined, ONE_MILLION_INPUT_AND_OUTPUT, undefined, released),
      ).toBe(cost);
      expect(pricing.table.get(model)?.aliasFor).toBeUndefined();
      expect(pricing.catalog.models.find((entry) => entry.model === model)?.canBePrimary).toBe(
        false,
      );
      expect(primaryModelAt(pricing.catalog, released)).toBe("gpt-6-astra");
    }
    expect(Object.keys(pricing.table.get("gpt-6.1-terra")?.tiers ?? {}).sort()).toEqual([
      "batch",
      "flex",
      "priority",
      "standard",
    ]);
    const request = {
      ...ONE_MILLION_INPUT_AND_OUTPUT,
      totalTokens: 400_000,
      inputTokens: 300_000,
      cachedInputTokens: 100_000,
      outputTokens: 100_000,
    };
    expect(estimate(pricing, "gpt-6.1-terra", "standard", request, 1_050_000)).toBeCloseTo(1.16);
    expect(estimate(pricing, "gpt-6.1-terra", "batch", request, 1_050_000)).toBeCloseTo(0.58);
    expect(estimate(pricing, "gpt-6.1-terra", "fast", request, 1_050_000)).toBeCloseTo(2.32);
    expect(
      estimate(pricing, "gpt-6-rosalind", "standard", request, 1_050_000, "2026-11-16"),
    ).toBeCloseTo(17.55);
    expect(
      estimate(pricing, "gpt-6-rosalind", "standard", request, 1_050_000, "2026-11-17"),
    ).toBeCloseTo(11.7);
    expect(Object.keys(pricing.table.get("gpt-6-rosalind")?.tiers ?? {})).toEqual(["standard"]);
  }
});

test("October 20 adds 12-hour writes while preserving 30-minute and tier rates", async () => {
  const sources = [
    await loadPricing({ source: "bundled" }),
    await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-10-19"),
  ];
  for (const { catalog } of sources) {
    const before = pricingAt(catalog, "gpt-6.1-sol", "2026-10-19");
    const after = pricingAt(catalog, "gpt-6.1-sol", "2026-10-20");
    expect(after?.effectiveFrom).toBe("2026-10-20");

    for (const [tier, context, write30m, write12h] of [
      ["standard", "short", 2.5, 5],
      ["standard", "long", 5, 10],
      ["flex", "short", 1.25, 2.5],
      ["ultrafast", "long", 30, 60],
    ] as const) {
      expect(before?.tiers?.[tier]?.[context]?.cacheWritePerMillion).toBe(write30m);
      expect(before?.tiers?.[tier]?.[context]?.cacheWrite12hPerMillion).toBeUndefined();
      expect(after?.tiers?.[tier]?.[context]?.cacheWritePerMillion).toBe(write30m);
      expect(after?.tiers?.[tier]?.[context]?.cacheWrite12hPerMillion).toBe(write12h);
    }
    expect(
      pricingAt(catalog, "gpt-rosalind-research", "2026-11-01")?.cacheWrite12hPerMillion,
    ).toBeUndefined();
    expect(pricingAt(catalog, "gpt-6.1-terra", "2026-10-26")?.cacheWrite12hPerMillion).toBe(2.5);
  }
});

test("image Batch pricing starts after Standard when both tiers are in the snapshot", async () => {
  const model = "gpt-image-2.6-flare";
  const { catalog } = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-16");

  expect(pricingAt(catalog, model, "2026-11-03")).toBeUndefined();
  expect(pricingAt(catalog, model, "2026-11-04")?.tiers?.standard?.short).toMatchObject({
    inputPerMillion: 5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 30,
  });
  expect(pricingAt(catalog, model, "2026-11-16")?.tiers?.batch).toBeUndefined();
  expect(pricingAt(catalog, model, "2026-11-17")?.tiers?.batch?.short).toMatchObject({
    inputPerMillion: 2.5,
    cachedInputPerMillion: 0.625,
    outputPerMillion: 15,
  });
});

test("retired rows preserve historical rates and only the tiers OpenAI offered", async () => {
  const pricing = await loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-11-06");
  const retired = pricingAt(pricing.catalog, "o4-mini", "2026-11-06");

  expect(Object.keys(retired?.tiers ?? {}).sort()).toEqual([
    "batch",
    "flex",
    "priority",
    "standard",
  ]);
  expect(retired?.tiers?.flex?.short).toMatchObject({
    inputPerMillion: 0.55,
    cachedInputPerMillion: 0.138,
    outputPerMillion: 2.2,
  });
  expect(retired?.tiers?.priority?.short.outputPerMillion).toBe(8);
  expect(pricingAt(pricing.catalog, "o4-mini", "2026-11-03")).toEqual(retired);

  const instruct = pricingAt(pricing.catalog, "gpt-3.5-turbo-instruct", "2026-11-06");
  expect(Object.keys(instruct?.tiers ?? {})).toEqual(["standard"]);
  expect(instruct?.tiers?.standard?.short).toMatchObject({
    inputPerMillion: 1.5,
    outputPerMillion: 2,
  });
  expect(pricingAt(pricing.catalog, "gpt-5.5-cyber", "2026-11-06")?.outputPerMillion).toBe(75);
  expect(pricingAt(pricing.catalog, "gpt-5.5-cyber-preview", "2026-11-06")?.outputPerMillion).toBe(
    75,
  );
});

test("December 11 removals retain their published tiers in live and bundled catalogs", async () => {
  const [bundled, live] = await Promise.all([
    loadPricing({ source: "bundled" }),
    loadFixture(OPENAI_PRICING_MARKDOWN_CACHE, "2026-12-11"),
  ]);
  const inputRates = {
    "gpt-5": { standard: 1.25, batch: 0.625, flex: 0.625, priority: 2.5 },
    "gpt-5-mini": { standard: 0.25, batch: 0.125, flex: 0.125, priority: 0.45 },
    "gpt-5-nano": { standard: 0.05, batch: 0.025, flex: 0.025 },
    "gpt-5-pro": { standard: 15, batch: 7.5 },
    o3: { standard: 2, batch: 1, flex: 1, priority: 3.5 },
    "o3-pro": { standard: 20, batch: 10 },
  };

  for (const { catalog, table } of [bundled, live]) {
    for (const [model, expected] of Object.entries(inputRates)) {
      const historical = pricingAt(catalog, model, "2026-12-10");
      expect(historical?.source).toBe("historical OpenAI pricing cache 2026-12-03");
      expect(
        Object.fromEntries(
          Object.entries(historical?.tiers ?? {}).map(([tier, rates]) => [tier, rates.short.inputPerMillion]),
        ),
      ).toEqual(expected);
      expect(pricingAt(catalog, model, "2026-12-11")).toEqual(historical);
    }
    const o3 = pricingAt(catalog, "o3", "2026-12-10");
    expect(o3?.tiers?.standard?.short).toMatchObject({ cachedInputPerMillion: 0.5, outputPerMillion: 8 });
    expect(o3?.tiers?.batch?.short.cachedInputPerMillion).toBeUndefined();
    expect(o3?.tiers?.flex?.short.cachedInputPerMillion).toBe(0.25);
    expect(table.get("gpt-5-codex")?.aliasFor).toBe("gpt-5");
    expect(table.get("gpt-5-chat-latest")?.aliasFor).toBe("gpt-5");
  }
});

test("retired image pricing preserves text and image rates and the original Batch cutoff", async () => {
  const pricing = await loadPricing({ source: "bundled" });
  const model = "gpt-image-1.5";

  expect(pricingAt(pricing.catalog, model, "2026-02-09")?.tiers?.batch).toBeUndefined();
  const batch = pricingAt(pricing.catalog, model, "2026-02-10");
  expect(batch?.effectiveFrom).toBe("2026-02-10");
  expect(batch?.tiers?.standard?.short).toMatchObject({
    inputPerMillion: 5,
    imageInputPerMillion: 8,
    cachedImageInputPerMillion: 2,
    outputPerMillion: 32,
  });
  expect(batch?.tiers?.batch?.short).toMatchObject({
    inputPerMillion: 2.5,
    cachedInputPerMillion: 0.63,
    imageInputPerMillion: 4,
    outputPerMillion: 16,
  });
  expect(pricingAt(pricing.catalog, model, "2026-12-01")).toEqual(batch);
  expect(
    estimate(pricing, "gpt-image-1.5-2025-12-16", "batch", undefined, undefined, "2026-12-01"),
  ).toBe(18.5);
});

test("a published ChatGPT Image row uses its own modality rates and supersedes the archive", async () => {
  const markdown = `Standard
### Grouped Pricing Table data
| Model | Modality | Input | Output | Cached input |
| --- | --- | --- | --- | --- |
| chatgpt-image-latest | Text | $6.00 | $12.00 | $1.50 |
| chatgpt-image-latest | Image | $10.00 | $38.00 | $2.50 |`;
  const pricing = await loadFixture(markdown, "2026-12-03");

  expect(pricing.table.get("chatgpt-image-latest")?.source).toBe(
    "developers.openai.com/api/docs/pricing.md",
  );
  expect(
    estimate(
      pricing,
      "chatgpt-image-latest",
      "standard",
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-12-02",
    ),
  ).toBe(37);
  expect(
    estimate(
      pricing,
      "chatgpt-image-latest",
      "standard",
      ONE_MILLION_INPUT_AND_OUTPUT,
      undefined,
      "2026-12-03",
    ),
  ).toBe(44);
});

test("both fine-tuning category spellings exclude training rows from token pricing", async () => {
  for (const category of ["Finetuning", "Fine-tuning"]) {
    const pricing = await loadFixture(
      OPENAI_PRICING_MARKDOWN_CACHE.replace("Fine-tuning", category),
      "2026-11-05",
    );
    for (const model of ["gpt-4.1-2025-04-14", "gpt-4.1-mini-2025-04-14", "gpt-4o-mini-2024-07-18"])
      expect(pricing.table.has(model)).toBe(false);
    expect(pricing.table.get("gpt-4o-2024-08-06")).toMatchObject({
      inputPerMillion: 2.5,
      cachedInputPerMillion: 1.25,
      outputPerMillion: 10,
    });
    expect(pricing.table.get("gpt-4.1")?.outputPerMillion).toBe(8);
  }
});

test("legal grouped tables reset the preceding Fast tier", async () => {
  const markdown = `Fast\n### Grouped Pricing Table data\n| Model | Input | Output | Cached input |\n| --- | --- | --- | --- |\n| gpt-probe | $8 | $40 | $0.8 |\n\nLegal model configurations\n### Grouped Pricing Table data\n| Model configuration | Input | Output | Cached input |\n| --- | --- | --- | --- |\n| gpt-law-probe | $10 | $50 | $1 |`;
  const pricing = await loadFixture(markdown, "2026-11-01");
  expect(Object.keys(pricing.table.get("gpt-law-probe")?.tiers ?? {})).toEqual(["standard"]);
  expect(pricing.table.get("gpt-law-probe")?.outputPerMillion).toBe(50);
});

test("custom 12-hour write rates override published history and are validated", async () => {
  const directory = join(tmpdir(), `codex-write-pricing-${crypto.randomUUID()}`);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "pricing.json");
  const custom = {
    model: "gpt-6.1-sol",
    inputPerMillion: 2,
    cachedInputPerMillion: 0.1,
    cacheWritePerMillion: 2.5,
    cacheWrite12hPerMillion: 7,
    outputPerMillion: 10,
  };
  writeFileSync(path, JSON.stringify([custom]));
  const flat = await loadPricing({
    source: "bundled",
    pricingJson: path,
    effectiveDate: "2026-10-18",
  });
  expect(pricingAt(flat.catalog, custom.model, "2026-10-18")?.cacheWrite12hPerMillion).toBe(7);
  writeFileSync(path, JSON.stringify([{ ...custom, effectiveFrom: "2026-10-18" }]));
  const dated = await loadPricing({ source: "bundled", pricingJson: path });
  expect(pricingAt(dated.catalog, custom.model, "2026-10-18")?.cacheWrite12hPerMillion).toBe(7);
  for (const invalid of [-1, NaN, Infinity]) {
    expect(() =>
      createModelCatalog([
        {
          ...custom,
          cacheWrite12hPerMillion: invalid,
          effectiveFrom: "2026-10-20",
          source: "test",
        },
      ]),
    ).toThrow("Invalid pricing rate");
  }
  const changed = await loadFixture(
    OPENAI_PRICING_MARKDOWN_CACHE.replace(
      "| gpt-6.1-sol | $2.00 | $10.00 | $0.10 | $2.50 | $5.00 |",
      "| gpt-6.1-sol | $2.00 | $10.00 | $0.10 | $2.50 | $7.00 |",
    ),
    "2026-11-02",
  );
  expect(pricingAt(changed.catalog, custom.model, "2026-11-01")?.cacheWrite12hPerMillion).toBe(5);
  expect(pricingAt(changed.catalog, custom.model, "2026-11-02")?.cacheWrite12hPerMillion).toBe(7);
});
