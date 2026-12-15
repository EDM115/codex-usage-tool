import type { ThemeChoice } from "./theme";

export type SourceMode = "hybrid" | "backend" | "local";
export type PricingSource = "bundled" | "openai" | "models.dev";

export type UsageTheme = {
  name: string;
  source: string;
  colors: {
    bg: string;
    panel: string;
    panel2: string;
    line: string;
    text: string;
    muted: string;
    accent: string;
    accent2: string;
    warning: string;
    cells: string[];
    series: string[];
  };
  fonts: {
    ui: string;
    code: string;
  };
};

export type UsageThemeOption = { id: ThemeChoice; theme: UsageTheme };

export type TokenBreakdown = {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};

export type CodexHome = {
  path: string;
  label: string;
};

export type ThreadMetadata = {
  threadId: string;
  rolloutPath: string;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  parentThreadId?: string;
  model?: string;
  reasoningEffort?: string;
  source?: string;
  tokensUsed?: number;
  archived?: boolean;
};

export type LocalThreadSummary = {
  homePath?: string;
  threadId: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  parentThreadId?: string;
  archived: boolean;
  homeLabel: string;
};

export type AttributionProvenance = "observed" | "metadata" | "inferred" | "missing";
export type CyberAccessProgram = "standard" | "daybreak_blue" | "daybreak_red";

export type TokenEvent = {
  eventId: string;
  homePath: string;
  homeLabel: string;
  rolloutPath: string;
  threadId: string;
  timestamp: string;
  date: string;
  model: string;
  modelAttribution?: AttributionProvenance;
  reasoningEffort?: string;
  reasoningEffortAttribution?: AttributionProvenance;
  serviceTier?: string;
  serviceTierInferred?: boolean;
  serviceTierAttribution?: AttributionProvenance;
  cyberAccessProgram?: CyberAccessProgram;
  source?: string;
  planType?: string;
  breakdown: TokenBreakdown;
  modelContextWindow?: number;
};

export type TimingSample = {
  id: string;
  kind: "assistant-message" | "turn";
  observedAt: string;
  date: string;
  outputTokens: number;
  durationMs: number;
  timeToFirstTokenMs?: number;
};

export type CapabilityUsageEvent = {
  eventId: string;
  homePath: string;
  homeLabel: string;
  rolloutPath: string;
  threadId: string;
  timestamp: string;
  date: string;
  kind: "skill" | "plugin";
  name: string;
  evidenceType: "injection" | "tool_call" | "skill_file_read";
  confidence: "high" | "medium";
  detail: string;
};

export type AccountTokenUsageSummary = {
  lifetimeTokens: number | null;
  peakDailyTokens: number | null;
  longestRunningTurnSec: number | null;
  currentStreakDays: number | null;
  longestStreakDays: number | null;
};

export type AccountTokenUsageDailyBucket = {
  startDate: string;
  tokens: number;
};

export type AccountProfileResponse = {
  summary: AccountTokenUsageSummary;
  dailyUsageBuckets: AccountTokenUsageDailyBucket[] | null;
};

export type AccountProfileSnapshot = {
  /** Opaque report scope from paymentAccountScope, never the raw authenticated account ID */
  accountId?: string;
  sourceHomes?: string[];
  fetched: boolean;
  endpoint?: string;
  error?: string;
  summary: AccountTokenUsageSummary;
  dailyUsageBuckets?: AccountTokenUsageDailyBucket[] | null;
};

export type WhamUsageResponse = {
  planType?: string;
  rateLimit?: {
    primaryUsedPercent?: number;
    secondaryUsedPercent?: number;
    primaryResetAt?: number | null;
    secondaryResetAt?: number | null;
  };
  credits?: {
    hasCredits?: boolean;
    unlimited?: boolean;
    balance?: string;
    overageLimitReached?: boolean;
    approxLocalMessages?: number[];
    approxCloudMessages?: number[];
  };
};

export type CreditBalanceObservation = { observedAt: string; balance: number };

export type WhamCreditUsageEvent = {
  fingerprint: string;
  date: string;
  productSurface: string;
  creditAmount: number;
};

export type ExternalCreditBalance = CreditBalanceObservation & {
  wallet: "api-platform" | "daybreak";
  label: string;
};

export type WhamDailyBreakdownBucket = {
  date: string;
  productSurfaceUsageValues: Record<string, number>;
  models: Array<{ model: string; speed?: string; credits: number }>;
  attribution?: Array<{
    value: number;
    threadSource: string;
    turnTrigger: string;
    model: string;
    surface: string;
  }> | null;
};

export type WhamPlanLimitHistory = {
  dataAsOf: string | null;
  coverageStart: string | null;
  coverageComplete: boolean;
  approximate: boolean;
  boundaryToleranceSeconds: number | null;
  periods: Array<{
    id: string;
    windowMinutes: 300 | 10080;
    planType: string;
    startsAt: string;
    endsAt: string;
    accountingComplete: boolean;
    usedBasisPoints: number | null;
    breakdowns: Array<{
      dimension: "thread_source" | "turn_trigger" | "model" | "surface";
      rows: Array<{ key: string; basisPoints: number }>;
    }> | null;
  }>;
};

export type WhamPlanLimitBalanceHistory = {
  windowMinutes: 300 | 10080;
  dataAsOf: string | null;
  capturedAt?: string;
  currentRemainingBasisPoints?: number;
  points: Array<{
    observedAt: string;
    estimatedResetAt: string | null;
    planType: string;
    remainingBasisPoints: number;
  }>;
};

export type WhamToolActivity = {
  dataFreshnessTs?: string;
  data: Array<{ date: string; rows: Array<{ key: string; label: string; count: number }> }>;
};

export type WhamTopChat = {
  /** Opaque account scope, inherited from its analytics snapshot when absent */
  accountId?: string;
  threadId: string;
  title: string;
  homeLabel: string;
  updatedAt?: string;
  dataStatus: string;
  fiveHourLimitPercent: number | null;
  weeklyLimitPercent: number | null;
  balanceUsageCredits: number | null;
  groups: Array<{
    model: string;
    reasoningEffort: string;
    speed: string;
    fiveHourLimitPercent: number | null;
    weeklyLimitPercent: number | null;
    balanceUsageCredits: number | null;
  }>;
};

export type WhamWorkspaceUsageBucket = {
  date: string;
  totals: Record<string, number>;
  clients: Array<Record<string, string | number>>;
  models: Array<Record<string, string | number>>;
};

export type WhamAnalytics = {
  /** Opaque report scope from paymentAccountScope */
  accountId?: string;
  accountLabel?: string;
  /** Flat account snapshots, each keeps its own plan and rate limits */
  accounts?: WhamAnalytics[];
  fetched: boolean;
  endpoints: Record<string, string>;
  error?: string;
  usage?: WhamUsageResponse;
  creditBalances?: CreditBalanceObservation[];
  creditUsageEvents?: WhamCreditUsageEvent[];
  dailyTokenUsageBreakdown?: {
    units?: string;
    groupBy?: string;
    dataFreshnessTs?: string;
    data: WhamDailyBreakdownBucket[];
  };
  planLimitHistory?: WhamPlanLimitHistory;
  planLimitBalanceHistory?: WhamPlanLimitBalanceHistory[];
  pluginUsage?: WhamToolActivity;
  skillUsage?: WhamToolActivity;
  topChats?: { dataAsOf?: string; chats: WhamTopChat[] };
  workspaceUsageCounts?: {
    groupBy?: string;
    data: WhamWorkspaceUsageBucket[];
  };
  tasks?: {
    currentCount: number;
    archivedCount?: number;
    archivedHasMore?: boolean;
    currentByEnvironment: Array<{ environment: string; count: number }>;
    currentByStatus: Array<{ status: string; count: number }>;
    currentByIntent: Array<{ intent: string; count: number }>;
    pullRequests: { total: number; open: number; merged: number; closed: number };
    diffStats: { filesModified: number; linesAdded: number; linesRemoved: number };
    recent: Array<{
      title: string;
      environment: string;
      status: string;
      branch?: string;
      updatedAt?: number;
      archived: boolean;
      pullRequests: number;
    }>;
  };
  totals: {
    credits: number;
    turns: number;
    threads: number;
    users: number;
    textTotalTokens: number;
  };
  byModel: Array<{ model: string; credits: number; turns: number; threads: number; users: number }>;
  byModelVariants: Array<{ model: string; speed: string; credits: number }>;
  bySurface: Array<{
    surface: string;
    credits: number;
    percent: number;
    turns: number;
    threads: number;
    users: number;
    textTotalTokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
  }>;
  bySource: Array<{
    source: string;
    credits: number;
    turns: number;
    threads: number;
    users: number;
    textTotalTokens: number;
  }>;
};

export type PricingTier = "standard" | "priority" | "ultrafast" | "batch" | "flex";

export type PricingRates = {
  inputPerMillion: number;
  cachedInputPerMillion?: number;
  imageInputPerMillion?: number;
  cachedImageInputPerMillion?: number;
  cacheWritePerMillion?: number; // Default write rate, 30 minutes for models with explicit cache lifetimes
  cacheWrite12hPerMillion?: number;
  outputPerMillion: number;
};

export type ContextPricing = {
  short: PricingRates;
  long?: PricingRates;
};

export type ModelPricing = PricingRates & {
  model: string;
  source: string;
  aliasFor?: string;
  tiers?: Partial<Record<PricingTier, ContextPricing>>;
};

export type LocalUsageSlice = {
  breakdown: TokenBreakdown;
  costUsd: number;
};

export type LocalReasoningUsage = LocalUsageSlice & {
  effort: string;
};

export type LocalServiceTierUsage = LocalUsageSlice & {
  serviceTier: string;
  inferredTokens: number;
};

export type LocalModelUsage = LocalUsageSlice & {
  model: string;
  reasoningEfforts: LocalReasoningUsage[];
  serviceTiers: LocalServiceTierUsage[];
};

export type AttributionMetric = {
  completeTokens: number;
  certainTokens: number;
};

export type UsageSource = {
  sourceId: string;
  kind: "codex-home" | "portable-legacy";
  label: string;
  path?: string;
  status: "complete" | "partial" | "unavailable";
  rolloutFiles: number;
  tokenEvents: number;
  distinctSessions: number;
};

export type DailyUsage = {
  date: string;
  totalTokens: number;
  backendTokens?: number;
  localTokens: TokenBreakdown;
  unattributedTokens: number;
  sourceTotal: "backend" | "local";
  models: Record<string, TokenBreakdown>;
  modelUsage: LocalModelUsage[];
  reasoningEfforts: Record<string, number>;
  homes: Record<string, number>;
  knownLocalCostUsd: number;
  cacheSavingsUsd: number;
  estimatedUnattributedCostUsd: number;
  estimatedCostUsd: number;
};

export type WeeklyUsage = {
  weekStart: string;
  totalTokens: number;
  backendTokens?: number;
  localTokens: TokenBreakdown;
  unattributedTokens: number;
  estimatedCostUsd: number;
};

export type PaymentTransactionFact = {
  /** Opaque account scope, part of the invoice identity when present */
  accountId?: string;
  paidAt?: string;
  subscription?: boolean;
  fingerprint: string;
  month: string;
  amountUsd: number;
};

export type PaymentSource = {
  kind: "api" | "json";
  label: string;
  status: "complete" | "partial" | "unavailable";
};

export type PaymentHistory = {
  /** Opaque report scope from paymentAccountScope */
  accountId?: string;
  /** Flat account histories retaining separate fetch timestamps and renewal evidence */
  accounts?: PaymentHistory[];
  fetchedAt?: string;
  currency: "USD";
  fetched: boolean;
  complete: boolean;
  endpoint?: string;
  error?: string;
  transactions: PaymentTransactionFact[];
  overrides: Record<string, number>;
  sources: PaymentSource[];
  diagnostics: {
    pages: number;
    skippedTransactions: number;
    duplicateTransactions: number;
    repeatedCursor: boolean;
    cacheHit?: boolean;
    importedHistoryHit?: boolean;
  };
};

export type UsageDataset = {
  schemaVersion: number;
  generatedAt: string;
  creditUsdRate?: number;
  timezone: string;
  sourceMode: SourceMode;
  dateRange: {
    from: string | null;
    to: string | null;
  };
  codexHomes: CodexHome[];
  sources: UsageSource[];
  authentication?: {
    homes: Array<{
      homePath: string;
      homeLabel: string;
      mode: "chatgpt" | "api-key" | "unavailable";
      accountId?: string;
    }>;
    diagnostics: string[];
  };
  profile?: {
    accounts?: AccountProfileSnapshot[];
    fetched: boolean;
    endpoint?: string;
    error?: string;
    summary: AccountTokenUsageSummary;
  };
  local: {
    rolloutFiles: number;
    tokenEvents: number;
    sqliteDatabases: number;
    sqliteThreads: number;
    parseErrors: Array<{ path: string; line?: number; error: string }>;
    modelUsage: LocalModelUsage[];
    capabilityEvents: CapabilityUsageEvent[];
    threads: LocalThreadSummary[];
    events?: TokenEvent[];
    timingSamples?: TimingSample[];
    auditFacts?: import("./local-audit").AuditFact[];
    delegationEdges?: import("./local-audit").DelegationEdge[];
    distinctSessions: number;
    attribution: {
      totalTokens: number;
      model: AttributionMetric;
      reasoningEffort: AttributionMetric;
      serviceTier: AttributionMetric;
    };
    coverage: {
      status: "complete" | "partial" | "unavailable";
      discoveredFiles: number;
      parsedFiles: number;
      failedFiles: number;
      malformedLines: number;
      missingRoots: string[];
    };
    cache: {
      version: number;
      hits: number;
      misses: number;
      invalidations: number;
      reusedBytes: number;
      readError?: string;
      writeError?: string;
    };
    merge: {
      duplicateEvents: number;
      duplicateSources: number;
      legacyOverlaps: number;
    };
  };
  pricing: {
    source: string;
    estimateModel?: string;
    models?: string[];
    fetchedAt?: string;
    warning?: string;
  };
  theme: UsageTheme;
  themeChoice: ThemeChoice;
  availableThemes: UsageThemeOption[];
  analytics?: WhamAnalytics;
  externalCreditBalances?: ExternalCreditBalance[];
  platform?: import("./platform-data").PlatformAnalytics;
  platformSources?: import("./platform-data").PlatformAnalytics[];
  payments: PaymentHistory;
  summary: {
    lifetimeTokens: number;
    peakDailyTokens: number;
    currentStreakDays: number | null;
    longestStreakDays: number | null;
    longestRunningTurnSec: number | null;
    localKnownTokens: number;
    unattributedTokens: number;
    knownLocalCostUsd: number;
    estimatedCostUsd: number;
    cachedInputTokens: number;
    cacheSavingsUsd: number;
  };
  daily: DailyUsage[];
  weekly: WeeklyUsage[];
};

export type CliOptions = {
  command: "generate" | "collect" | "help";
  codexHomes: string[];
  codexRoots: string[];
  usageJsons: string[];
  noAutoDiscovery: boolean;
  noHistory: boolean;
  refreshPayments?: boolean;
  outDir: string;
  from: string | null;
  to: string | null;
  timezone?: string;
  source: SourceMode;
  profileJson?: string;
  noApi: boolean;
  baseUrl: string;
  pricingSource: PricingSource;
  pricingJson?: string;
  estimateModel?: string;
  noPng: boolean;
  silent: boolean;
  analyticsJson?: string;
  paymentsJson?: string;
  creditBalancesJson?: string;
  creditUsdRate?: number;
  platformAnalytics?: boolean;
  platformJsons: string[];
  theme?: ThemeChoice;
  sections: import("./sections").ReportSection[];
};
