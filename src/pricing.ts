import type {
  ContextPricing,
  ModelPricing,
  PricingRates,
  PricingSource,
  PricingTier,
  TokenBreakdown,
} from "./types";

import { readFileSync } from "node:fs";

import {
  addPricingPeriod,
  BUNDLED_MODEL_DEFINITIONS,
  createModelCatalog,
  ensureModelDefinition,
  pricingAt,
  primaryModelAt,
  validateModelCatalog,
  type ModelCatalog,
  type ModelPricingDefinition,
} from "./model-catalog";
import { OPENAI_PRICING_MARKDOWN_CACHE } from "./openai-pricing-cache";

export type PricingLoadResult = {
  table: Map<string, ModelPricing>;
  catalog: ModelCatalog;
  source: string;
  fetchedAt?: string;
  warning?: string;
};

const OPENAI_PRICING_URL = "https://developers.openai.com/api/docs/pricing.md";
const MODELS_DEV_URL = "https://models.dev/api.json";
const BUNDLED_PRICING_DATE = "2026-12-12";
const HISTORICAL_PRICING_SOURCE = "historical OpenAI pricing cache";
// https://developers.openai.com/api/docs/pricing, published Pacific calendar date
const ULTRAFAST_LIST_START = "2027-03-01";
const BUNDLED_PRICE_CHANGE_DATES: Readonly<Record<string, string>> = {
  "gpt-5.6-sol": "2026-12-02",
  "gpt-6-rosalind": "2026-11-17",
  "gpt-6-astra-law": "2026-11-17",
  "gpt-6-cyber": "2026-12-03",
};

const GPT_56_SOL_PROMOTIONAL_PRICING = `
### Standard pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-sol | $4.00 | $20.00 | $0.40 | $5.00 | $10.00 | $8.00 | $30.00 | $0.80 | $10.00 | $20.00 |
### Batch pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-sol | $2.00 | $10.00 | $0.20 | $2.50 | $5.00 | $4.00 | $15.00 | $0.40 | $5.00 | $10.00 |
### Flex pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-sol | $2.00 | $10.00 | $0.20 | $2.50 | $5.00 | $4.00 | $15.00 | $0.40 | $5.00 | $10.00 |
### Fast pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-5.6-sol | $8.00 | $40.00 | $0.80 | $10.00 | $20.00 | $16.00 | $60.00 | $1.60 | $20.00 | $40.00 |
`;
export const LONG_CONTEXT_THRESHOLD = 272_000;
const ROSALIND_BILLING_START = "2026-10-05";
// https://developers.openai.com/api/docs/changelog, October 20 cache lifetime announcement
const CACHE_WRITE_12H_START = "2026-10-20";
const BUNDLED_TIER_START_DATES: Record<string, Partial<Record<PricingTier, string>>> = {
  // OpenAI API changelog, February 10 GPT Image Batch API launch
  "gpt-image-1.5": { batch: "2026-02-10" },
  "gpt-image-1-mini": { batch: "2026-02-10" },
  "chatgpt-image-latest": { batch: "2026-02-10" },
  "gpt-6-astra": { ultrafast: "2026-09-29" },
  "gpt-6.1-sol": { ultrafast: "2026-10-08" },
  "gpt-image-2.5-sunburst": { batch: "2026-09-29" },
  "gpt-image-2.5-flare": { batch: "2026-09-29" },
  // Batch first appeared in the November 17 snapshot
  "gpt-image-2.6-sunburst": { batch: "2026-11-17" },
  "gpt-image-2.6-flare": { batch: "2026-11-17" },
};
const LONG_CONTEXT_MODELS = new Set([
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-rosalind",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.6-cyber",
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.4-pro",
]);

// Removed from the current page, grouped by the last cached snapshot and retained for recorded usage
const RETIRED_OPENAI_PRICING_MARKDOWN = {
  "2026-10-17": `
### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-3.5-turbo-1106 | $1.00 | $2.00 | - |
| gpt-3.5-turbo-instruct | $1.50 | $2.00 | - |
| davinci-002 | $2.00 | $2.00 | - |
| babbage-002 | $0.40 | $0.40 | - |
| gpt-image-1 | $5.00 | $40.00 | $1.25 |
### Batch pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-3.5-turbo-1106 | $1.00 | $2.00 | - |
| davinci-002 | $1.00 | $1.00 | - |
| babbage-002 | $0.20 | $0.20 | - |
| gpt-image-1 | $2.50 | $20.00 | $0.63 |
`,
  // November 4 removal assumed by the maintainer, original release and pricing dates remain intact
  "2026-11-01": `
### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1-nano | $0.10 | $0.40 | $0.025 |
| gpt-4o-2024-05-13 | $5.00 | $15.00 | - |
| o1 | $15.00 | $60.00 | $7.50 |
| o1-pro | $150.00 | $600.00 | - |
| o4-mini | $1.10 | $4.40 | $0.275 |
| o3-mini | $1.10 | $4.40 | $0.55 |
| gpt-4-turbo-2024-04-09 | $10.00 | $30.00 | - |
| gpt-4-0613 | $30.00 | $60.00 | - |
| gpt-3.5-turbo | $0.50 | $1.50 | - |
| gpt-3.5-turbo-0125 | $0.50 | $1.50 | - |
### Batch pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1-nano | $0.05 | $0.20 | - |
| gpt-4o-2024-05-13 | $2.50 | $7.50 | - |
| o1 | $7.50 | $30.00 | - |
| o1-pro | $75.00 | $300.00 | - |
| o4-mini | $0.55 | $2.20 | - |
| o3-mini | $0.55 | $2.20 | - |
| gpt-4-turbo-2024-04-09 | $5.00 | $15.00 | - |
| gpt-4-0613 | $15.00 | $30.00 | - |
| gpt-3.5-turbo-0125 | $0.25 | $0.75 | - |
### Flex pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| o4-mini | $0.55 | $2.20 | $0.138 |
### Fast pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-4.1-nano | $0.20 | $0.80 | $0.05 |
| gpt-4o-2024-05-13 | $8.75 | $26.25 | - |
| o4-mini | $2.00 | $8.00 | $0.50 |
`,
  "2026-11-05": `
### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5.5-cyber | $12.50 | $75.00 | $1.25 |
`,
  // December 1, 2026 shutdown, https://developers.openai.com/api/docs/deprecations
  "2026-11-25": `
### Standard pricing data
| Model | Modality | Input | Output | Cached input |
| --- | --- | --- | --- | --- |
| gpt-image-1.5 | Image | $8.00 | $32.00 | $2.00 |
| gpt-image-1.5 | Text | $5.00 | $10.00 | $1.25 |
| gpt-image-1-mini | Image | $2.50 | $8.00 | $0.25 |
| gpt-image-1-mini | Text | $2.00 | - | $0.20 |
| chatgpt-image-latest | Image | $8.00 | $32.00 | $2.00 |
| chatgpt-image-latest | Text | $5.00 | $10.00 | $1.25 |
### Batch pricing data
| Model | Modality | Input | Output | Cached input |
| --- | --- | --- | --- | --- |
| gpt-image-1.5 | Image | $4.00 | $16.00 | $1.00 |
| gpt-image-1.5 | Text | $2.50 | $5.00 | $0.63 |
| gpt-image-1-mini | Image | $1.25 | $4.00 | $0.13 |
| gpt-image-1-mini | Text | $1.00 | - | $0.10 |
| chatgpt-image-latest | Image | $4.00 | $16.00 | $1.00 |
| chatgpt-image-latest | Text | $2.50 | $5.00 | $0.63 |
`,
  // December 11, 2026 shutdown, https://developers.openai.com/api/docs/deprecations
  "2026-12-03": `
### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5 | $1.25 | $10.00 | $0.125 |
| gpt-5-mini | $0.25 | $2.00 | $0.025 |
| gpt-5-nano | $0.05 | $0.40 | $0.005 |
| gpt-5-pro | $15.00 | $120.00 | - |
| o3-pro | $20.00 | $80.00 | - |
| o3 | $2.00 | $8.00 | $0.50 |
### Batch pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5 | $0.625 | $5.00 | $0.0625 |
| gpt-5-mini | $0.125 | $1.00 | $0.0125 |
| gpt-5-nano | $0.025 | $0.20 | $0.0025 |
| gpt-5-pro | $7.50 | $60.00 | - |
| o3-pro | $10.00 | $40.00 | - |
| o3 | $1.00 | $4.00 | - |
### Flex pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5 | $0.625 | $5.00 | $0.0625 |
| gpt-5-mini | $0.125 | $1.00 | $0.0125 |
| gpt-5-nano | $0.025 | $0.20 | $0.0025 |
| o3 | $1.00 | $4.00 | $0.25 |
### Fast pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-5 | $2.50 | $20.00 | $0.25 |
| gpt-5-mini | $0.45 | $3.60 | $0.045 |
| o3 | $3.50 | $14.00 | $0.875 |
`,
};

// Previous rates grouped by their source snapshot
const OPENAI_PRICING_HISTORY_MARKDOWN = {
  "2026-11-05": `
### Standard pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-6-astra-law | $10.00 | $50.00 | $1.00 |

| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6-rosalind | $15.00 | $75.00 | $1.50 | $18.75 | $37.50 | $30.00 | $112.50 | $3.00 | $37.50 | $75.00 |
`,
  "2026-12-02": `
### Standard pricing data
| Model | Input | Output | Cached input | 30m write | 12h write |
| --- | --- | --- | --- | --- | --- |
| gpt-6-cyber (short context) | $20.00 | $100.00 | $2.00 | $25.00 | $50.00 |
| gpt-6-cyber (long context) | $40.00 | $150.00 | $4.00 | - | - |
`,
};

const BUNDLED: ModelPricing[] = [
  // OpenAI docs fallback, present in OpenAI pricing, not currently in models.dev OpenAI table
  {
    model: "chat-latest",
    inputPerMillion: 4,
    cachedInputPerMillion: 0.4,
    cacheWritePerMillion: 5,
    outputPerMillion: 20,
    source: "alias:gpt-5.6-sol",
    aliasFor: "gpt-5.6-sol",
  },

  // GPT-5.6 latest flagship models
  {
    model: "gpt-5.6-sol",
    inputPerMillion: 4,
    cachedInputPerMillion: 0.4,
    cacheWritePerMillion: 5,
    outputPerMillion: 20,
    source: "bundled/OpenAI pricing snapshot 2026-08-21",
  },
  {
    model: "gpt-5.6-terra",
    inputPerMillion: 2,
    cachedInputPerMillion: 0.2,
    cacheWritePerMillion: 2.5,
    outputPerMillion: 12,
    source: "bundled/OpenAI pricing snapshot 2026-07-30",
  },
  {
    model: "gpt-5.6-luna",
    inputPerMillion: 0.2,
    cachedInputPerMillion: 0.02,
    cacheWritePerMillion: 0.25,
    outputPerMillion: 1.2,
    source: "bundled/OpenAI pricing snapshot 2026-07-30",
  },

  // GPT-5.5/GPT-5.4
  {
    model: "gpt-5.5",
    inputPerMillion: 5,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 30,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.5-pro",
    inputPerMillion: 30,
    outputPerMillion: 180,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.4",
    inputPerMillion: 2.5,
    cachedInputPerMillion: 0.25,
    outputPerMillion: 15,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.4-mini",
    inputPerMillion: 0.75,
    cachedInputPerMillion: 0.075,
    outputPerMillion: 4.5,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.4-nano",
    inputPerMillion: 0.2,
    cachedInputPerMillion: 0.02,
    outputPerMillion: 1.25,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.4-pro",
    inputPerMillion: 30,
    outputPerMillion: 180,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // GPT-5.3 Codex/Spark
  {
    model: "gpt-5.3-chat-latest",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.3-codex",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.3-codex-spark",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // GPT-5.2
  {
    model: "gpt-5.2",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.2-chat-latest",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.2-codex",
    inputPerMillion: 1.75,
    cachedInputPerMillion: 0.175,
    outputPerMillion: 14,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.2-pro",
    inputPerMillion: 21,
    outputPerMillion: 168,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // GPT-5.1
  {
    model: "gpt-5.1",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.13,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.1-chat-latest",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.1-codex",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.1-codex-max",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5.1-codex-mini",
    inputPerMillion: 0.25,
    cachedInputPerMillion: 0.025,
    outputPerMillion: 2,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // GPT-5
  {
    model: "gpt-5",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5-chat-latest",
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5-codex",
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5-mini",
    inputPerMillion: 0.25,
    cachedInputPerMillion: 0.025,
    outputPerMillion: 2,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5-nano",
    inputPerMillion: 0.05,
    cachedInputPerMillion: 0.005,
    outputPerMillion: 0.4,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-5-pro",
    inputPerMillion: 15,
    outputPerMillion: 120,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // GPT-4.1/GPT-4o current and dated aliases
  {
    model: "gpt-4.1",
    inputPerMillion: 2,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 8,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4.1-mini",
    inputPerMillion: 0.4,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 1.6,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4.1-nano",
    inputPerMillion: 0.1,
    cachedInputPerMillion: 0.03,
    outputPerMillion: 0.4,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4o",
    inputPerMillion: 2.5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4o-2024-05-13",
    inputPerMillion: 5,
    outputPerMillion: 15,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4o-2024-08-06",
    inputPerMillion: 2.5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4o-2024-11-20",
    inputPerMillion: 2.5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 10,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4o-mini",
    inputPerMillion: 0.15,
    cachedInputPerMillion: 0.08,
    outputPerMillion: 0.6,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // Reasoning models
  {
    model: "o1",
    inputPerMillion: 15,
    cachedInputPerMillion: 7.5,
    outputPerMillion: 60,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o1-pro",
    inputPerMillion: 150,
    outputPerMillion: 600,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o3",
    inputPerMillion: 2,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 8,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o3-mini",
    inputPerMillion: 1.1,
    cachedInputPerMillion: 0.55,
    outputPerMillion: 4.4,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o3-pro",
    inputPerMillion: 20,
    outputPerMillion: 80,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o3-deep-research",
    inputPerMillion: 10,
    cachedInputPerMillion: 2.5,
    outputPerMillion: 40,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o4-mini",
    inputPerMillion: 1.1,
    cachedInputPerMillion: 0.275,
    outputPerMillion: 4.4,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "o4-mini-deep-research",
    inputPerMillion: 2,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 8,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // Legacy text models still present in models.dev
  {
    model: "gpt-3.5-turbo",
    inputPerMillion: 0.5,
    outputPerMillion: 1.5,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4",
    inputPerMillion: 30,
    outputPerMillion: 60,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "gpt-4-turbo",
    inputPerMillion: 10,
    outputPerMillion: 30,
    source: "bundled/models.dev snapshot 2026-07-01",
  },

  // Token-priced non-chat rows that models.dev's parser can also load
  {
    model: "gpt-image-2",
    inputPerMillion: 5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 30,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "text-embedding-3-large",
    inputPerMillion: 0.13,
    outputPerMillion: 0,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "text-embedding-3-small",
    inputPerMillion: 0.02,
    outputPerMillion: 0,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
  {
    model: "text-embedding-ada-002",
    inputPerMillion: 0.1,
    outputPerMillion: 0,
    source: "bundled/models.dev snapshot 2026-07-01",
  },
];

export async function loadPricing(options: {
  source: PricingSource;
  pricingJson?: string;
  fetcher?: typeof fetch;
  effectiveDate?: string;
}): Promise<PricingLoadResult> {
  const effectiveDate = options.effectiveDate ?? new Date().toISOString().slice(0, 10);

  if (options.pricingJson) {
    const raw = JSON.parse(readFileSync(options.pricingJson, "utf8"));
    const source = `file:${options.pricingJson}`;
    const table = pricingTableFromObject(raw, source);
    const catalog = bundledPricingCatalog();
    const history = pricingHistoryFromObject(raw, source);

    if (history.length > 0) {
      const pricingKeys = new Set<string>();

      for (const row of history) {
        const key = `${row.model}|${row.effectiveFrom}`;

        if (pricingKeys.has(key)) {
          throw new Error(`Duplicate pricing definition for ${row.model} on ${row.effectiveFrom}`);
        }

        pricingKeys.add(key);
        ensureModelDefinition(catalog, row.model, row.effectiveFrom, source);
        addPricingPeriod(catalog, row);
      }

      validateModelCatalog(catalog);
    } else {
      // Only explicit file rows override history, bundled rows retain their billing dates
      const overrides = new Map([...table].filter(([, row]) => row.source === source));
      overlayCurrentPricing(catalog, overrides, effectiveDate);
    }

    return {
      table,
      catalog,
      source,
    };
  }

  if (options.source === "bundled") {
    const table = bundledPricingTable();

    return {
      table,
      catalog: bundledPricingCatalog(table),
      source: "bundled effective-dated OpenAI pricing cache + models.dev snapshot",
    };
  }

  const fetcher = options.fetcher ?? fetch;
  const [openAiResult, modelsDevResult] = await Promise.allSettled([
    fetchOpenAiPricing(fetcher),
    fetchModelsDevPricing(fetcher),
  ]);
  const warnings: string[] = [];
  let openAiMarkdown = OPENAI_PRICING_MARKDOWN_CACHE;
  let openAiSource = "bundled OpenAI pricing cache";
  let fetchedAt: string | undefined;

  if (openAiResult.status === "fulfilled") {
    openAiMarkdown = openAiResult.value;
    openAiSource = "developers.openai.com/api/docs/pricing.md";
    fetchedAt = new Date().toISOString();
  } else {
    warnings.push(
      `OpenAI pricing fetch failed, using bundled cache : ${errorMessage(openAiResult.reason)}`,
    );
  }

  const ultrafastPricing = effectiveDate < ULTRAFAST_LIST_START ? "promotion" : "list";
  const table = pricingTableFromOpenAiMarkdown(openAiMarkdown, openAiSource, ultrafastPricing);

  if (table.size === 0) {
    warnings.push(
      "OpenAI pricing Markdown contained no usable text pricing rows, using bundled cache",
    );
    mergePricingTables(
      table,
      pricingTableFromOpenAiMarkdown(
        OPENAI_PRICING_MARKDOWN_CACHE,
        "bundled OpenAI pricing cache",
        ultrafastPricing,
      ),
    );
  }

  const officialKeys = new Set(table.keys());
  addBundledFallbackRows(table);

  if (modelsDevResult.status === "fulfilled") {
    addModelsDevFallbackRows(table, modelsDevResult.value, "models.dev/api.json");
    fetchedAt ??= new Date().toISOString();
  } else {
    warnings.push(
      `models.dev pricing fetch failed, using bundled fallback rows : ${errorMessage(modelsDevResult.reason)}`,
    );
  }

  applyOpenAiAliases(table, officialKeys);
  const catalog = overlayCurrentPricing(bundledPricingCatalog(), table, effectiveDate, true);

  return {
    table,
    catalog,
    source: `bundled effective-dated history + ${openAiSource} current snapshot + models.dev fallback`,
    fetchedAt,
    warning: warnings.length > 0 ? warnings.join(", ") : undefined,
  };
}

export function estimateBreakdownCost(
  breakdown: TokenBreakdown,
  model: string,
  pricing: ModelCatalog,
  estimateModel?: string,
  options: { date?: string; serviceTier?: string; modelContextWindow?: number } = {},
): number {
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const primaryModel = primaryModelAt(pricing, date);
  const row =
    pricingAt(pricing, model, date) ??
    (estimateModel ? pricingAt(pricing, estimateModel, date) : undefined) ??
    (primaryModel ? pricingAt(pricing, primaryModel, date) : undefined);

  if (!row) {
    return 0;
  }

  const tier = normalizePricingTier(options.serviceTier);
  const contextPricing = row.tiers?.[tier] ?? row.tiers?.standard ?? { short: ratesFromRow(row) };
  const useLongContext =
    typeof options.modelContextWindow === "number" &&
    options.modelContextWindow > LONG_CONTEXT_THRESHOLD &&
    breakdown.inputTokens > LONG_CONTEXT_THRESHOLD;
  const rates = useLongContext && contextPricing.long ? contextPricing.long : contextPricing.short;
  const cached = Math.max(0, breakdown.cachedInputTokens);
  const nonCached = Math.max(0, breakdown.inputTokens - cached);
  const inputCost = (nonCached / 1_000_000) * rates.inputPerMillion;
  const cachedCost = (cached / 1_000_000) * (rates.cachedInputPerMillion ?? rates.inputPerMillion);
  const outputCost = (Math.max(0, breakdown.outputTokens) / 1_000_000) * rates.outputPerMillion;

  return inputCost + cachedCost + outputCost;
}

export function estimateCacheSavingsUsd(
  breakdown: TokenBreakdown,
  model: string,
  pricing: ModelCatalog,
  estimateModel?: string,
  options: { date?: string; serviceTier?: string; modelContextWindow?: number } = {},
): number {
  const cached = Math.max(0, breakdown.cachedInputTokens);

  if (cached === 0) {
    return 0;
  }

  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const primaryModel = primaryModelAt(pricing, date);
  const row =
    pricingAt(pricing, model, date) ??
    (estimateModel ? pricingAt(pricing, estimateModel, date) : undefined) ??
    (primaryModel ? pricingAt(pricing, primaryModel, date) : undefined);

  if (!row) {
    return 0;
  }

  const tier = normalizePricingTier(options.serviceTier);
  const contextPricing = row.tiers?.[tier] ?? row.tiers?.standard ?? { short: ratesFromRow(row) };
  const useLongContext =
    typeof options.modelContextWindow === "number" &&
    options.modelContextWindow > LONG_CONTEXT_THRESHOLD &&
    breakdown.inputTokens > LONG_CONTEXT_THRESHOLD;
  const rates = useLongContext && contextPricing.long ? contextPricing.long : contextPricing.short;
  const cachedRate = rates.cachedInputPerMillion ?? rates.inputPerMillion;

  return (cached / 1_000_000) * Math.max(0, rates.inputPerMillion - cachedRate);
}

export function estimateUnattributedCost(
  tokens: number,
  _observedLocalCost: number,
  _observedLocalTokens: number,
  estimateModel: string | undefined,
  pricing: ModelCatalog,
  options: { date?: string } = {},
): number {
  if (tokens <= 0) {
    return 0;
  }

  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const primaryModel = primaryModelAt(pricing, date);
  const row =
    (estimateModel ? pricingAt(pricing, estimateModel, date) : undefined) ??
    (primaryModel ? pricingAt(pricing, primaryModel, date) : undefined);

  if (!row) {
    return 0;
  }

  const rates = row.tiers?.standard?.short ?? ratesFromRow(row);

  return (tokens / 1_000_000) * rates.inputPerMillion;
}

function pricingTableFromOpenAiMarkdown(
  markdown: string,
  source: string,
  ultrafastPricing: "promotion" | "list" = "promotion",
): Map<string, ModelPricing> {
  const parsed = new Map<
    string,
    {
      model: string;
      longContext: boolean;
      tiers: Partial<Record<PricingTier, PricingRates>>;
      longTiers: Partial<Record<PricingTier, PricingRates>>;
    }
  >();
  const componentPattern =
    /<TextTokenPricingTables[\s\S]*?tier="(standard|batch|flex|priority|fast|ultrafast)"[\s\S]*?rows=\{\[([\s\S]*?)\]\}\s*\/>/g;

  for (const component of markdown.matchAll(componentPattern)) {
    const tier = component[1] === "fast" ? "priority" : (component[1] as PricingTier);
    const rows = component[2];
    const rowPattern = /\[\s*"([^"]+)"\s*,([\s\S]*?)\]/g;

    for (const rowMatch of rows.matchAll(rowPattern)) {
      const label = rowMatch[1];
      const model = normalizeOpenAiModelLabel(label);
      const rates = parseOpenAiRates(rowMatch[2]);

      if (!rates) {
        continue;
      }

      const key = model.toLowerCase();
      const current = parsed.get(key) ?? {
        model,
        longContext: LONG_CONTEXT_MODELS.has(key) || /<\s*272k\s+context/i.test(label),
        tiers: {},
        longTiers: {},
      };
      current.longContext ||= LONG_CONTEXT_MODELS.has(key) || /<\s*272k\s+context/i.test(label);
      current.tiers[tier] = rates;
      parsed.set(key, current);
    }
  }

  const markdownTablePattern =
    /^[\t ]*(?:###[\t ]+((?:standard|batch|flex|priority|fast|ultrafast)(?: +mode)? +pricing data|(?:grouped )?pricing table data|ultrafast (promotion|list) pricing data)|####[\t ]+((?:standard|batch|flex|priority|fast|ultrafast)(?: +mode)?))[\t ]*\r?$/gim;

  for (const section of markdown.matchAll(markdownTablePattern)) {
    const variant = section[2]?.toLowerCase();
    if (variant && variant !== ultrafastPricing) continue;

    const heading = (section[1] ?? section[3]).toLowerCase();
    const preceding = markdown.slice(0, section.index);
    const tierLabel = /^(?:grouped )?pricing table/.test(heading)
      ? ([
          ...preceding.matchAll(
            /^[\t ]*(standard|batch|flex|priority|(?:ultra)?fast(?: mode)?|cyber models|life sciences models|legal model configurations|specialized models|multimodal models|images|audio|realtime & audio|transcription|tools)[\t ]*\r?$/gim,
          ),
        ]
          .at(-1)?.[1]
          .toLowerCase() ?? "standard")
      : heading.split(/\s+/, 1)[0];
    const tier = normalizePricingTier(tierLabel.replace(/ mode$/, ""));
    const sectionBody = markdown
      .slice((section.index ?? 0) + section[0].length)
      .split(/^[\t ]*#{1,6}\s/m, 1)[0];
    const lines = sectionBody.split(/\r?\n/);
    for (let headerIndex = 0; headerIndex < lines.length; headerIndex += 1) {
      if (
        !lines[headerIndex].trimStart().startsWith("|") ||
        !/^\s*\|[\s:|\-]+\|\s*$/.test(lines[headerIndex + 1] ?? "")
      )
        continue;

      const headers = parseMarkdownTableRow(lines[headerIndex]).map((header) =>
        header.toLowerCase(),
      );

      const modelIndex = headers.indexOf(
        headers.includes("model") ? "model" : "model configuration",
      );
      if (modelIndex < 0 || headers.includes("training") || headers.includes("estimated cost")) {
        continue;
      }

      const tableRows: string[][] = [];

      for (
        let index = headerIndex + 2;
        index < lines.length && lines[index].trimStart().startsWith("|");
        index += 1
      ) {
        tableRows.push(parseMarkdownTableRow(lines[index]));
      }

      for (const cells of tableRows) {
        const label = cells[modelIndex];
        if (!label) {
          continue;
        }
        const model = normalizeOpenAiModelLabel(label);
        const longOnly = /\(long context\)$/i.test(label);
        const modalityIndex = headers.indexOf("modality");
        const isImageModel = model.startsWith("gpt-image-") || model === "chatgpt-image-latest";
        // Keep text rates for generic rollouts and retain image input rates for modality-aware usage
        const textRow =
          modalityIndex >= 0 && isImageModel && cells[modalityIndex]?.toLowerCase() === "image"
            ? tableRows.find(
                (row) => row[modelIndex] === label && row[modalityIndex]?.toLowerCase() === "text",
              )
            : undefined;
        if (modalityIndex >= 0 && !textRow) {
          continue;
        }
        const shortRates = textRow
          ? parseMarkdownPricingRates(
              headers,
              cells.map((cell, index) => (headers[index] === "output" ? cell : textRow[index])),
              "short",
            )
          : parseMarkdownPricingRates(headers, cells, "short");

        if (!shortRates) {
          continue;
        }
        if (textRow) {
          const imageRates = parseMarkdownPricingRates(headers, cells, "short");
          if (imageRates) {
            shortRates.imageInputPerMillion = imageRates.inputPerMillion;
            shortRates.cachedImageInputPerMillion = imageRates.cachedInputPerMillion;
          }
        }

        const longRates = longOnly ? shortRates : parseMarkdownPricingRates(headers, cells, "long");
        const key = model.toLowerCase();
        const current = parsed.get(key) ?? {
          model,
          longContext: LONG_CONTEXT_MODELS.has(key) || /<\s*272k\s+context/i.test(label),
          tiers: {},
          longTiers: {},
        };
        current.longContext ||=
          Boolean(longRates) || LONG_CONTEXT_MODELS.has(key) || /<\s*272k\s+context/i.test(label);
        if (!longOnly) {
          current.tiers[tier] = shortRates;
        }

        if (longRates) {
          current.longTiers[tier] = longRates;
        }

        parsed.set(key, current);
      }
    }
  }

  const table = new Map<string, ModelPricing>();

  for (const [key, parsedRow] of parsed) {
    const standard = parsedRow.tiers.standard;

    if (!standard) {
      continue;
    }

    const tiers: Partial<Record<PricingTier, ContextPricing>> = {};

    for (const [tier, rates] of Object.entries(parsedRow.tiers) as [PricingTier, PricingRates][]) {
      tiers[tier] = {
        short: rates,
        long:
          parsedRow.longTiers[tier] ??
          (tier === "standard" && parsedRow.longContext ? longContextRates(rates) : undefined),
      };
    }

    // The combined Ultrafast table shows only the 3× promotion, with the March 1 switch to 6× in a footnote
    const ultrafast = tiers.ultrafast;
    if (
      ultrafastPricing === "list" &&
      (key === "gpt-6.2-astra" || key === "gpt-6.2-sol") &&
      ultrafast && ultrafast.short.inputPerMillion === standard.inputPerMillion * 3
    ) {
      tiers.ultrafast = {
        short: scaleRates(ultrafast.short, 2),
        long: ultrafast.long ? scaleRates(ultrafast.long, 2) : undefined,
      };
    }

    table.set(key, {
      model: parsedRow.model,
      ...standard,
      source,
      tiers,
    });
  }

  return table;
}

function parseMarkdownTableRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function parseMarkdownPricingRates(
  headers: string[],
  cells: string[],
  context: "short" | "long",
): PricingRates | undefined {
  const value = (column: string) => {
    let index = headers.indexOf(`${context} context ${column}`);
    if (index < 0 && context === "short") {
      index = headers.indexOf(column);
    }
    return index < 0 ? undefined : parsePriceValue(cells[index] ?? "");
  };
  const input = value("input");
  const output = value("output");

  if (typeof input !== "number" || typeof output !== "number") {
    return undefined;
  }

  return {
    inputPerMillion: input,
    cachedInputPerMillion: value("cached input"),
    cacheWritePerMillion: value("30m write") ?? value("cache writes"),
    ...(value("12h write") === undefined ? {} : { cacheWrite12hPerMillion: value("12h write") }),
    outputPerMillion: output,
  };
}

function parseOpenAiRates(rawValues: string): PricingRates | undefined {
  const values = rawValues.split(",").map(parsePriceValue);

  if (values.length !== 3 && values.length !== 4) {
    return undefined;
  }

  const [input, cached] = values;
  const cacheWrite = values.length === 4 ? values[2] : undefined;
  const output = values.at(-1);

  if (typeof input !== "number" || typeof output !== "number") {
    return undefined;
  }

  return {
    inputPerMillion: input,
    cachedInputPerMillion: typeof cached === "number" ? cached : undefined,
    cacheWritePerMillion: typeof cacheWrite === "number" ? cacheWrite : undefined,
    outputPerMillion: output,
  };
}

function parsePriceValue(value: string): number | undefined {
  const normalized = value
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/^\$/, "");

  if (normalized === "-" || normalized === "null" || normalized === "") {
    return undefined;
  }

  const parsed = Number(normalized);

  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizeOpenAiModelLabel(label: string): string {
  return label
    .replace(/\s*\((?:<\s*272k\s+context length|(?:short|long) context)\)\s*$/i, "")
    .trim();
}

async function fetchOpenAiPricing(fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(OPENAI_PRICING_URL);

  if (!response.ok) {
    throw new Error(`OpenAI pricing returned ${response.status}`);
  }

  const markdown = await response.text();

  if (pricingTableFromOpenAiMarkdown(markdown, "validation").size === 0) {
    throw new Error("OpenAI pricing response did not contain usable text pricing rows");
  }

  return markdown;
}

async function fetchModelsDevPricing(fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(MODELS_DEV_URL);

  if (!response.ok) {
    throw new Error(`models.dev returned ${response.status}`);
  }

  return response.json();
}

function addModelsDevFallbackRows(
  table: Map<string, ModelPricing>,
  raw: any,
  source: string,
): void {
  const provider = raw?.openai;
  const models = provider?.models ?? {};

  for (const [id, model] of Object.entries<any>(models)) {
    const cost = model?.cost;
    const key = id.toLowerCase();

    if (
      table.has(key) ||
      !cost ||
      typeof cost.input !== "number" ||
      typeof cost.output !== "number"
    ) {
      continue;
    }

    const standard: PricingRates = {
      inputPerMillion: cost.input,
      cachedInputPerMillion: typeof cost.cache_read === "number" ? cost.cache_read : undefined,
      cacheWritePerMillion: typeof cost.cache_write === "number" ? cost.cache_write : undefined,
      outputPerMillion: cost.output,
    };
    const long = pricingRatesFromModelsDev(cost.context_over_200k);
    const standardContext: ContextPricing = { short: standard, long };
    const priorityContext: ContextPricing = {
      short: scaleRates(standard, 2),
      long: long ? scaleRates(long, 2) : undefined,
    };

    table.set(key, {
      model: id,
      ...standard,
      source,
      tiers: { standard: standardContext, priority: priorityContext },
    });
  }
}

function pricingTableFromObject(raw: any, source: string): Map<string, ModelPricing> {
  const table = bundledPricingTable();
  const rows = Array.isArray(raw) ? raw : Object.values(raw);

  for (const row of rows as any[]) {
    const model = row.model ?? row.id;
    const input = row.inputPerMillion ?? row.input ?? row.input_per_million;
    const output = row.outputPerMillion ?? row.output ?? row.output_per_million;

    if (typeof model !== "string" || typeof input !== "number" || typeof output !== "number") {
      continue;
    }

    const standard: PricingRates = {
      inputPerMillion: input,
      cachedInputPerMillion:
        row.cachedInputPerMillion ?? row.cache_read ?? row.cached_input_per_million,
      ...(typeof row.imageInputPerMillion === "number"
        ? { imageInputPerMillion: row.imageInputPerMillion }
        : {}),
      ...(typeof row.cachedImageInputPerMillion === "number"
        ? { cachedImageInputPerMillion: row.cachedImageInputPerMillion }
        : {}),
      cacheWritePerMillion:
        row.cacheWritePerMillion ?? row.cache_write ?? row.cache_write_per_million,
      ...(typeof row.cacheWrite12hPerMillion === "number"
        ? { cacheWrite12hPerMillion: row.cacheWrite12hPerMillion }
        : {}),
      outputPerMillion: output,
    };

    table.set(model.toLowerCase(), {
      model,
      ...standard,
      source,
      tiers: { standard: { short: standard } },
    });
  }

  return table;
}

function pricingHistoryFromObject(raw: any, source: string): ModelPricingDefinition[] {
  const rows = Array.isArray(raw) ? raw : Object.values(raw);
  const history: ModelPricingDefinition[] = [];

  for (const row of rows as any[]) {
    const model = row.model ?? row.id;
    const effectiveFrom = row.effectiveFrom ?? row.effective_from;
    const input = row.inputPerMillion ?? row.input ?? row.input_per_million;
    const output = row.outputPerMillion ?? row.output ?? row.output_per_million;

    if (
      typeof model !== "string" ||
      typeof effectiveFrom !== "string" ||
      typeof input !== "number" ||
      typeof output !== "number"
    ) {
      continue;
    }

    const standard: PricingRates = {
      inputPerMillion: input,
      cachedInputPerMillion:
        row.cachedInputPerMillion ?? row.cache_read ?? row.cached_input_per_million,
      ...(typeof row.imageInputPerMillion === "number"
        ? { imageInputPerMillion: row.imageInputPerMillion }
        : {}),
      ...(typeof row.cachedImageInputPerMillion === "number"
        ? { cachedImageInputPerMillion: row.cachedImageInputPerMillion }
        : {}),
      cacheWritePerMillion:
        row.cacheWritePerMillion ?? row.cache_write ?? row.cache_write_per_million,
      ...(typeof row.cacheWrite12hPerMillion === "number"
        ? { cacheWrite12hPerMillion: row.cacheWrite12hPerMillion }
        : {}),
      outputPerMillion: output,
    };

    history.push({
      model: model.toLowerCase(),
      ...standard,
      effectiveFrom,
      source,
      tiers: row.tiers ?? { standard: { short: standard } },
    });
  }

  return history.sort(
    (a, b) => a.model.localeCompare(b.model) || a.effectiveFrom.localeCompare(b.effectiveFrom),
  );
}

function bundledPricingTable(): Map<string, ModelPricing> {
  const table = pricingTableFromOpenAiMarkdown(
    OPENAI_PRICING_MARKDOWN_CACHE,
    `bundled OpenAI pricing cache ${BUNDLED_PRICING_DATE}`,
  );
  const officialKeys = new Set(table.keys());

  addBundledFallbackRows(table);
  applyOpenAiAliases(table, officialKeys);

  return table;
}

export function bundledPricingCatalog(table = bundledPricingTable()): ModelCatalog {
  const catalog = createModelCatalog();
  const previousPricing = new Map(
    Object.entries(OPENAI_PRICING_HISTORY_MARKDOWN).flatMap(([date, markdown]) => [
      ...pricingTableFromOpenAiMarkdown(markdown, `${HISTORICAL_PRICING_SOURCE} ${date}`),
    ]),
  );
  const promotionalPricing = pricingTableFromOpenAiMarkdown(
    GPT_56_SOL_PROMOTIONAL_PRICING,
    `${HISTORICAL_PRICING_SOURCE} 2026-12-01`,
  );
  const listPricing = pricingTableFromOpenAiMarkdown(
    OPENAI_PRICING_MARKDOWN_CACHE,
    `bundled OpenAI pricing cache ${BUNDLED_PRICING_DATE}`,
    "list",
  );

  for (const [key, row] of table) {
    if (row.aliasFor || catalog.aliases.some((alias) => alias.alias.toLowerCase() === key)) {
      continue;
    }

    const definition = BUNDLED_MODEL_DEFINITIONS.find(
      (candidate) => candidate.model.toLowerCase() === key,
    );
    // An unlisted model is only known as of this snapshot, not an invented release date
    const effectiveFrom = definition?.releasedOn ?? BUNDLED_PRICING_DATE;
    const changedOn = BUNDLED_PRICE_CHANGE_DATES[key];
    const publishedOn = changedOn ?? effectiveFrom;
    let cacheWriteHistoryRow = row;
    let cacheWriteHistoryStart = publishedOn;
    ensureModelDefinition(catalog, key, effectiveFrom, row.source);

    if (key === "gpt-5.6-sol" || key === "gpt-5.6-terra" || key === "gpt-5.6-luna") {
      const reducedOn = key === "gpt-5.6-sol" ? "2026-08-21" : "2026-07-30";
      const reducedRates = promotionalPricing.get(key) ?? row;
      addPricingPeriod(catalog, preReductionGpt56Pricing(key));
      addPricingPeriod(
        catalog,
        pricingDefinition(pricingForPublishedDate(reducedRates, reducedOn), reducedOn),
      );
      if (changedOn)
        addPricingPeriod(
          catalog,
          pricingDefinition(pricingForPublishedDate(row, changedOn), changedOn),
        );
      cacheWriteHistoryRow = reducedRates;
      cacheWriteHistoryStart = reducedOn;
    } else if (key === "gpt-rosalind-research") {
      addPricingPeriod(
        catalog,
        standardPricingPeriod(
          key,
          effectiveFrom,
          0,
          0,
          0,
          "https://developers.openai.com/api/docs/changelog",
        ),
      );
      addPricingPeriod(catalog, pricingDefinition(row, ROSALIND_BILLING_START));
    } else {
      const previous = previousPricing.get(key);
      if (changedOn && previous) {
        addPricingPeriod(catalog, pricingDefinition(previous, effectiveFrom));
      }
      addPricingPeriod(
        catalog,
        pricingDefinition(pricingForPublishedDate(row, publishedOn), publishedOn),
      );
      const tierStartDates = new Set(Object.values(BUNDLED_TIER_START_DATES[key] ?? {}));
      for (const startsOn of tierStartDates) {
        if (startsOn <= publishedOn) continue;
        addPricingPeriod(
          catalog,
          pricingDefinition(pricingForPublishedDate(row, startsOn), startsOn),
        );
      }
      const listRow = listPricing.get(key);
      if (listRow && !samePricing(row, listRow)) {
        addPricingPeriod(catalog, pricingDefinition(listRow, ULTRAFAST_LIST_START));
      }
    }
    if (
      cacheWriteHistoryRow.cacheWrite12hPerMillion !== undefined &&
      cacheWriteHistoryStart < CACHE_WRITE_12H_START
    ) {
      addPricingPeriod(
        catalog,
        pricingDefinition(
          pricingForPublishedDate(cacheWriteHistoryRow, CACHE_WRITE_12H_START),
          CACHE_WRITE_12H_START,
        ),
      );
    }
  }

  seedDocumentedPriceHistory(catalog, table);
  validateModelCatalog(catalog);

  return catalog;
}

function overlayCurrentPricing(
  catalog: ModelCatalog,
  table: Map<string, ModelPricing>,
  effectiveDate: string,
  respectPublishedDates = false,
): ModelCatalog {
  for (const [key, snapshotRow] of table) {
    if (
      snapshotRow.aliasFor ||
      (respectPublishedDates && snapshotRow.source.startsWith(HISTORICAL_PRICING_SOURCE))
    ) {
      continue;
    }

    const definition = BUNDLED_MODEL_DEFINITIONS.find(
      (candidate) => candidate.model.toLowerCase() === key,
    );
    const firstPublishedOn = BUNDLED_PRICE_CHANGE_DATES[key] ?? definition?.releasedOn;
    if (respectPublishedDates && firstPublishedOn && firstPublishedOn > effectiveDate) {
      continue;
    }

    const startsOn =
      respectPublishedDates &&
      key === "gpt-rosalind-research" &&
      effectiveDate < ROSALIND_BILLING_START
        ? ROSALIND_BILLING_START
        : effectiveDate;
    const row = respectPublishedDates
      ? pricingForPublishedDate(snapshotRow, startsOn)
      : snapshotRow;
    ensureModelDefinition(catalog, key, startsOn, row.source);
    const current = pricingAt(catalog, key, startsOn);

    if (!current || !samePricing(current, row)) {
      addPricingPeriod(catalog, pricingDefinition(row, startsOn));
    }
  }

  validateModelCatalog(catalog);

  return catalog;
}

function pricingForPublishedDate(row: ModelPricing, date: string): ModelPricing {
  const starts = BUNDLED_TIER_START_DATES[row.model.toLowerCase()];
  const tiers = row.tiers ? { ...row.tiers } : undefined;
  for (const [tier, startsOn] of Object.entries(starts ?? {}) as [PricingTier, string][]) {
    if (!tiers) break;
    if (date < startsOn) delete tiers[tier];
  }
  if (date < CACHE_WRITE_12H_START) {
    const without12h = (rates: PricingRates): PricingRates => {
      const { cacheWrite12hPerMillion, ...earlier } = rates;
      return earlier;
    };
    if (tiers) {
      for (const [tier, context] of Object.entries(tiers) as [PricingTier, ContextPricing][]) {
        tiers[tier] = {
          short: without12h(context.short),
          ...(context.long ? { long: without12h(context.long) } : {}),
        };
      }
    }
    const { cacheWrite12hPerMillion, ...earlier } = row;
    return { ...earlier, tiers };
  }
  return { ...row, tiers };
}

function pricingDefinition(row: ModelPricing, effectiveFrom: string): ModelPricingDefinition {
  return {
    ...row,
    model: row.model.toLowerCase(),
    effectiveFrom,
  };
}

function preReductionGpt56Pricing(
  model: "gpt-5.6-sol" | "gpt-5.6-terra" | "gpt-5.6-luna",
): ModelPricingDefinition {
  const standard =
    model === "gpt-5.6-sol"
      ? {
          inputPerMillion: 5,
          cachedInputPerMillion: 0.5,
          cacheWritePerMillion: 6.25,
          outputPerMillion: 30,
        }
      : model === "gpt-5.6-terra"
        ? {
            inputPerMillion: 2.5,
            cachedInputPerMillion: 0.25,
            cacheWritePerMillion: 3.125,
            outputPerMillion: 15,
          }
        : {
            inputPerMillion: 1,
            cachedInputPerMillion: 0.1,
            cacheWritePerMillion: 1.25,
            outputPerMillion: 6,
          };
  const standardLong =
    model === "gpt-5.6-sol"
      ? {
          inputPerMillion: 10,
          cachedInputPerMillion: 1,
          cacheWritePerMillion: 12.5,
          outputPerMillion: 45,
        }
      : model === "gpt-5.6-terra"
        ? {
            inputPerMillion: 5,
            cachedInputPerMillion: 0.5,
            cacheWritePerMillion: 6.25,
            outputPerMillion: 22.5,
          }
        : {
            inputPerMillion: 2,
            cachedInputPerMillion: 0.2,
            cacheWritePerMillion: 2.5,
            outputPerMillion: 9,
          };
  const half = scaleRates(standard, 0.5);
  const halfLong = scaleRates(standardLong, 0.5);

  return {
    model,
    ...standard,
    effectiveFrom: "2026-07-09",
    source: "https://openai.com/index/gpt-5-6/",
    tiers: {
      standard: { short: standard, long: standardLong },
      batch: { short: half, long: halfLong },
      flex: { short: half, long: halfLong },
      priority: {
        short:
          model === "gpt-5.6-sol"
            ? { ...scaleRates(standard, 2), outputPerMillion: 60 }
            : scaleRates(standard, 2),
      },
    },
  };
}

function seedDocumentedPriceHistory(catalog: ModelCatalog, table: Map<string, ModelPricing>): void {
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-4o",
      "2024-05-13",
      5,
      undefined,
      15,
      "https://openai.com/index/hello-gpt-4o/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-4o",
      "2024-08-06",
      2.5,
      undefined,
      10,
      "https://openai.com/index/api-prompt-caching/",
    ),
  );
  const gpt4o = table.get("gpt-4o");

  if (gpt4o) {
    addPricingPeriod(catalog, pricingDefinition(gpt4o, "2024-10-01"));
  }

  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-4o-mini",
      "2024-07-18",
      0.15,
      undefined,
      0.6,
      "https://openai.com/index/gpt-4o-mini-advancing-cost-efficient-intelligence/",
    ),
  );
  const gpt4oMini = table.get("gpt-4o-mini");

  if (gpt4oMini) {
    addPricingPeriod(catalog, pricingDefinition(gpt4oMini, "2024-10-01"));
  }

  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-3.5-turbo",
      "2023-03-01",
      2,
      undefined,
      2,
      "https://openai.com/index/introducing-chatgpt-and-whisper-apis/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-3.5-turbo",
      "2023-06-13",
      1.5,
      undefined,
      2,
      "https://openai.com/index/function-calling-and-other-api-updates/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-3.5-turbo",
      "2023-11-06",
      1,
      undefined,
      2,
      "https://openai.com/index/new-models-and-developer-products-announced-at-devday/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "gpt-3.5-turbo",
      "2024-01-25",
      0.5,
      undefined,
      1.5,
      "https://openai.com/index/new-embedding-models-and-api-updates/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "text-embedding-ada-002",
      "2022-12-15",
      0.4,
      undefined,
      0,
      "https://openai.com/index/new-and-improved-embedding-model/",
    ),
  );
  addPricingPeriod(
    catalog,
    standardPricingPeriod(
      "text-embedding-ada-002",
      "2023-06-13",
      0.1,
      undefined,
      0,
      "https://openai.com/index/function-calling-and-other-api-updates/",
    ),
  );
}

function standardPricingPeriod(
  model: string,
  effectiveFrom: string,
  inputPerMillion: number,
  cachedInputPerMillion: number | undefined,
  outputPerMillion: number,
  source: string,
): ModelPricingDefinition {
  const short: PricingRates = {
    inputPerMillion,
    cachedInputPerMillion,
    outputPerMillion,
  };

  return {
    model,
    ...short,
    effectiveFrom,
    source,
    tiers: { standard: { short } },
  };
}

function samePricing(left: ModelPricing, right: ModelPricing): boolean {
  return JSON.stringify(pricingFingerprint(left)) === JSON.stringify(pricingFingerprint(right));
}

function pricingFingerprint(row: ModelPricing) {
  return {
    inputPerMillion: row.inputPerMillion,
    cachedInputPerMillion: row.cachedInputPerMillion,
    imageInputPerMillion: row.imageInputPerMillion,
    cachedImageInputPerMillion: row.cachedImageInputPerMillion,
    cacheWritePerMillion: row.cacheWritePerMillion,
    cacheWrite12hPerMillion: row.cacheWrite12hPerMillion,
    outputPerMillion: row.outputPerMillion,
    tiers: row.tiers,
  };
}

function addBundledFallbackRows(table: Map<string, ModelPricing>): void {
  for (const [date, markdown] of Object.entries(RETIRED_OPENAI_PRICING_MARKDOWN)) {
    for (const [key, row] of pricingTableFromOpenAiMarkdown(
      markdown,
      `${HISTORICAL_PRICING_SOURCE} ${date}`,
    )) {
      if (!table.has(key)) table.set(key, row);
    }
  }
  for (const bundledRow of BUNDLED) {
    const key = bundledRow.model.toLowerCase();

    if (table.has(key)) {
      continue;
    }

    const standard = ratesFromRow(bundledRow);
    table.set(key, {
      ...bundledRow,
      tiers: {
        standard: { short: standard },
        priority: { short: scaleRates(standard, 2) },
      },
    });
  }
}

function findPricing(model: string, pricing: Map<string, ModelPricing>): ModelPricing | undefined {
  const key = model.toLowerCase();

  if (pricing.has(key)) {
    return resolveAlias(pricing.get(key), pricing);
  }

  const simplified = key.replace(/-\d{4}-\d{2}-\d{2}$/, "");

  if (pricing.has(simplified)) {
    return resolveAlias(pricing.get(simplified), pricing);
  }

  if (key.includes("codex") && pricing.has(key.replace("-codex", ""))) {
    return resolveAlias(pricing.get(key.replace("-codex", "")), pricing);
  }

  return undefined;
}

function applyOpenAiAliases(table: Map<string, ModelPricing>, officialKeys: Set<string>): void {
  // Auto-review is reported as a private codex-auto-review/guardian model. Keep a current-table
  // alias for compatibility until an exact public pricing row appears, dated resolution lives in
  // model-catalog.ts
  // https://alignment.openai.com/auto-review/
  // https://github.com/openai/codex/issues/20981
  // https://github.com/openai/codex/issues/19420
  // https://github.com/yuya-takeyama/junrei/pull/67
  const explicitAliases = new Map<string, string>([
    ["chat-latest", "gpt-5.6-sol"],
    ["codex-auto-review", "gpt-5.6-luna"],
    ["guardian", "gpt-5.6-luna"],
    ["gpt-5.1-codex-mini", "gpt-5-mini"],
    ["gpt-5.6", "gpt-5.6-sol"],
    ["gpt-daybreak-blue-latest", "gpt-5.6-sol"],
    ["gpt-daybreak-red-latest", "gpt-5.6-cyber"],
    ["daybreak-blue-latest", "gpt-daybreak-blue-latest"],
    ["daybreak-red-latest", "gpt-daybreak-red-latest"],
  ]);

  for (const key of table.keys()) {
    const canonical = key.replace(/-(?:codex(?:-max)?|chat-latest)$/, "");
    if (canonical === key) continue;

    if (officialKeys.has(canonical) || table.get(canonical)?.source.startsWith(HISTORICAL_PRICING_SOURCE)) {
      explicitAliases.set(key, canonical);
    }
  }

  for (const [alias, canonical] of explicitAliases) {
    if (officialKeys.has(alias)) {
      continue;
    }

    const target = table.get(canonical);

    if (!target) {
      continue;
    }

    table.set(alias, {
      ...target,
      model: alias,
      aliasFor: canonical,
      source: `alias:${canonical}`,
    });
  }
}

function resolveAlias(
  row: ModelPricing | undefined,
  pricing: Map<string, ModelPricing>,
): ModelPricing | undefined {
  const visited = new Set<string>();

  while (row?.aliasFor) {
    const key = row.aliasFor.toLowerCase();

    if (visited.has(key)) {
      return undefined;
    }

    visited.add(key);
    row = pricing.get(key);
  }

  return row;
}

function normalizePricingTier(serviceTier?: string): PricingTier {
  switch (serviceTier?.toLowerCase()) {
    case "priority":
    case "fast":
      return "priority";
    case "ultrafast":
      return "ultrafast";
    case "batch":
      return "batch";
    case "flex":
      return "flex";
    default:
      return "standard";
  }
}

function ratesFromRow(row: ModelPricing): PricingRates {
  return {
    inputPerMillion: row.inputPerMillion,
    cachedInputPerMillion: row.cachedInputPerMillion,
    ...(row.imageInputPerMillion === undefined
      ? {}
      : { imageInputPerMillion: row.imageInputPerMillion }),
    ...(row.cachedImageInputPerMillion === undefined
      ? {}
      : { cachedImageInputPerMillion: row.cachedImageInputPerMillion }),
    cacheWritePerMillion: row.cacheWritePerMillion,
    ...(row.cacheWrite12hPerMillion === undefined
      ? {}
      : { cacheWrite12hPerMillion: row.cacheWrite12hPerMillion }),
    outputPerMillion: row.outputPerMillion,
  };
}

function pricingRatesFromModelsDev(cost: any): PricingRates | undefined {
  if (!cost || typeof cost.input !== "number" || typeof cost.output !== "number") {
    return undefined;
  }

  return {
    inputPerMillion: cost.input,
    cachedInputPerMillion: typeof cost.cache_read === "number" ? cost.cache_read : undefined,
    cacheWritePerMillion: typeof cost.cache_write === "number" ? cost.cache_write : undefined,
    outputPerMillion: cost.output,
  };
}

function scaleRates(rates: PricingRates, multiplier: number): PricingRates {
  return {
    inputPerMillion: rates.inputPerMillion * multiplier,
    cachedInputPerMillion:
      typeof rates.cachedInputPerMillion === "number"
        ? rates.cachedInputPerMillion * multiplier
        : undefined,
    ...(rates.imageInputPerMillion === undefined
      ? {}
      : { imageInputPerMillion: rates.imageInputPerMillion * multiplier }),
    ...(rates.cachedImageInputPerMillion === undefined
      ? {}
      : { cachedImageInputPerMillion: rates.cachedImageInputPerMillion * multiplier }),
    cacheWritePerMillion:
      typeof rates.cacheWritePerMillion === "number"
        ? rates.cacheWritePerMillion * multiplier
        : undefined,
    ...(rates.cacheWrite12hPerMillion === undefined
      ? {}
      : { cacheWrite12hPerMillion: rates.cacheWrite12hPerMillion * multiplier }),
    outputPerMillion: rates.outputPerMillion * multiplier,
  };
}

function longContextRates(rates: PricingRates): PricingRates {
  return {
    inputPerMillion: rates.inputPerMillion * 2,
    cachedInputPerMillion:
      typeof rates.cachedInputPerMillion === "number" ? rates.cachedInputPerMillion * 2 : undefined,
    cacheWritePerMillion:
      typeof rates.cacheWritePerMillion === "number" ? rates.cacheWritePerMillion * 2 : undefined,
    ...(rates.cacheWrite12hPerMillion === undefined
      ? {}
      : { cacheWrite12hPerMillion: rates.cacheWrite12hPerMillion * 2 }),
    outputPerMillion: rates.outputPerMillion * 1.5,
  };
}

function mergePricingTables(
  target: Map<string, ModelPricing>,
  source: Map<string, ModelPricing>,
): void {
  for (const [key, row] of source) {
    target.set(key, row);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
