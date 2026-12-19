import type {
  LocalReasoningUsage,
  LocalServiceTierUsage,
  TokenBreakdown,
  UsageDataset,
  UsageTheme,
  WhamAnalytics,
} from "./types";

import { readFileSync } from "node:fs";

import { themeColorScheme } from "./theme";
import { paymentDateTotals } from "./payments";
import { planBalanceRuntimeSource, planBalanceSources } from "./plan-balance";
import { buildCombinedPlatformUsage } from "./platform-combined";
import { platformSnapshots, platformSourceArtifactName } from "./platform-data";
import {
  auditHourFormatter,
  auditHourOfWeek,
  auditReportRuntimeSource,
  turnTimingServiceTier,
  type AuditTokenEvent,
} from "./local-audit-report";
import type { AuditFact } from "./local-audit";
import { buildLocalToolActivity } from "./local-tool-activity";
import { createModelCatalog, resolveModelAt, type ModelCatalog } from "./model-catalog";
import { rangeForPreset, reportRuntimeSource } from "./report-runtime";
import { LOCAL_AUDIT_REPORT_SECTIONS, REPORT_SECTIONS, type ReportSection } from "./sections";
import { extendedAnalyticsRuntimeSource } from "./report-extended";
import { observationDates, observationRuntimeSource } from "./report-observations";
import {
  platformReportRuntimeSource,
  platformViews,
  summarizePlatformForReport,
} from "./report-platform";
import { compactNumber, escapeHtml, money, pluralize } from "./util";

const CODEX_ICON_DATA_URI = `data:image/webp;base64,${readFileSync(
  new URL("../codex_icon.webp", import.meta.url),
).toString("base64")}`;

type ProgressColorPair = { dark: string; light: string };

// Launch artwork guides the hue, with separate shades for shared releases and light backgrounds
const MODEL_PROGRESS_COLORS: Record<string, ProgressColorPair> = {
  "gpt-6.3-astra": { dark: "#75c5ff", light: "#1767a6" },
  "gpt-6.3-astra-healthcare": { dark: "#93e1f7", light: "#147790" },
  "gpt-6.2-astra": { dark: "#9ab4d6", light: "#45648d" },
  "gpt-6.2-astra-healthcare": { dark: "#83d6cf", light: "#1b756e" },
  "gpt-6.2-astra-law": { dark: "#2dcab7", light: "#026e9f" },
  "gpt-6.2-sol": { dark: "#dca16f", light: "#94532b" },
  "gpt-6.2-sol-healthcare": { dark: "#f1c6a0", light: "#865b39" },
  "gpt-6.1-sol": { dark: "#f9b64c", light: "#99600a" },
  "gpt-6.1-sol-healthcare": { dark: "#fef4b2", light: "#80651d" },
  "gpt-6.1-terra": { dark: "#83a5dc", light: "#366ca3" },
  "gpt-6.1-terra-healthcare": { dark: "#92d5db", light: "#276e7b" },
  "gpt-6-astra": { dark: "#eacfb5", light: "#866143" },
  "gpt-6-astra-healthcare": { dark: "#a6e3d4", light: "#28725c" },
  "gpt-6-astra-law": { dark: "#a9e15f", light: "#557622" },
  "gpt-6-sol": { dark: "#fecf66", light: "#906500" },
  "gpt-6-luna": { dark: "#b7d4ef", light: "#486d93" },
  "gpt-6-luna-healthcare": { dark: "#bbf0df", light: "#337061" },
  "gpt-6-rosalind": { dark: "#72c8a4", light: "#105232" },
  "gpt-6-cyber": { dark: "#e5aa75", light: "#8d5a37" },
  "gpt-5.6-sol": { dark: "#f09469", light: "#a54123" },
  "gpt-5.6-terra": { dark: "#679de1", light: "#316db0" },
  "gpt-5.6-luna": { dark: "#b0d2fa", light: "#526997" },
  "gpt-5.6-cyber": { dark: "#ff9665", light: "#a34220" },
  "gpt-5.5-cyber": { dark: "#fd8f61", light: "#b04315" },
  "gpt-5.5-cyber-preview": { dark: "#f1aea3", light: "#a74642" },
  "gpt-5.4-cyber": { dark: "#ffc77a", light: "#9a5b00" },
  "gpt-daybreak-blue-latest": { dark: "#55b7f3", light: "#0067a5" },
  "gpt-daybreak-red-latest": { dark: "#ff6868", light: "#b4242f" },
  "gpt-rosalind-research": { dark: "#40d4ce", light: "#087974" },
  "gpt-rosalind-discovery": { dark: "#9fd380", light: "#487323" },
  "gpt-live-1": { dark: "#13cc8d", light: "#017466" },
  "gpt-live-1.1": { dark: "#929eff", light: "#4a55c4" },
  "gpt-live-1.2": { dark: "#e6b692", light: "#744b35" },
  "gpt-5.5": { dark: "#eaa6e4", light: "#983783" },
  "gpt-5.5-pro": { dark: "#aecdfc", light: "#4266ae" },
  "gpt-5.4": { dark: "#fc9f5e", light: "#ad4815" },
  "gpt-5.4-mini": { dark: "#f79e98", light: "#a64442" },
  "gpt-5.4-nano": { dark: "#f67899", light: "#a22a56" },
  "gpt-5.4-pro": { dark: "#b8c7ff", light: "#505cb5" },
  "gpt-5.3-chat-latest": { dark: "#f7c367", light: "#945d12" },
  "gpt-5.3-codex": { dark: "#8490ff", light: "#3347e5" },
  "gpt-5.3-codex-spark": { dark: "#ab94ff", light: "#5937d6" },
  "gpt-5.2": { dark: "#f97563", light: "#b23c30" },
  "gpt-5.2-chat-latest": { dark: "#f99965", light: "#a94b20" },
  "gpt-5.2-codex": { dark: "#48c9ff", light: "#126ea2" },
  "gpt-5.2-pro": { dark: "#dfa9d4", light: "#8f427e" },
  "gpt-5.1": { dark: "#f39cde", light: "#9c387f" },
  "gpt-5.1-chat-latest": { dark: "#fbd29d", light: "#915b1f" },
  "gpt-5.1-codex": { dark: "#bdd7ff", light: "#4669a0" },
  "gpt-5.1-codex-max": { dark: "#fcd95f", light: "#876500" },
  "gpt-5.1-codex-mini": { dark: "#ead4ff", light: "#7446a7" },
  "gpt-5": { dark: "#fa929e", light: "#b33855" },
  "gpt-5-chat-latest": { dark: "#fa7697", light: "#aa2a55" },
  "gpt-5-codex": { dark: "#4dccff", light: "#006d9c" },
  "gpt-5-mini": { dark: "#fba373", light: "#a7471d" },
  "gpt-5-nano": { dark: "#f8c27f", light: "#8c5c18" },
  "gpt-5-pro": { dark: "#d8c5fa", light: "#71559e" },
  "gpt-5-search-api": { dark: "#f399e1", light: "#913d87" },
  "gpt-4.1": { dark: "#42b8f5", light: "#0173d5" },
  "gpt-4.1-mini": { dark: "#63e1da", light: "#087a73" },
  "gpt-4.1-nano": { dark: "#9af6a8", light: "#287835" },
  "gpt-4o": { dark: "#659cff", light: "#0f68c9" },
  "gpt-4o-2024-05-13": { dark: "#afcbdc", light: "#386b8d" },
  "gpt-4o-2024-08-06": { dark: "#f1bbc3", light: "#9f465b" },
  "gpt-4o-2024-11-20": { dark: "#a9a2d8", light: "#62559a" },
  "gpt-4o-mini": { dark: "#5fdde3", light: "#007884" },
  "gpt-4": { dark: "#5ee8d3", light: "#007866" },
  "gpt-4-0314": { dark: "#98f7d3", light: "#247453" },
  "gpt-4-0613": { dark: "#5fdaa4", light: "#11754c" },
  "gpt-4-32k": { dark: "#8def9f", light: "#357835" },
  "gpt-4-turbo": { dark: "#f9dcae", light: "#855e23" },
  "gpt-4-turbo-2024-04-09": { dark: "#afb6c6", light: "#505d7d" },
  "gpt-4-0125-preview": { dark: "#d999e2", light: "#893d96" },
  "gpt-4-1106-preview": { dark: "#eed2d0", light: "#905153" },
  "gpt-4-1106-vision-preview": { dark: "#9ca7b1", light: "#52636f" },
  "gpt-3.5-turbo": { dark: "#6eda6a", light: "#2d762c" },
  "gpt-3.5-turbo-0125": { dark: "#dc71d6", light: "#93328e" },
  "gpt-3.5-turbo-1106": { dark: "#bfc0cd", light: "#5c6076" },
  "gpt-3.5-turbo-0613": { dark: "#74f46f", light: "#34732b" },
  "gpt-3.5-0301": { dark: "#82dc83", light: "#387536" },
  "gpt-3.5-turbo-instruct": { dark: "#96dc83", light: "#447633" },
  "gpt-3.5-turbo-16k-0613": { dark: "#b5e68e", light: "#51742a" },
  "davinci-002": { dark: "#61de5d", light: "#106a0d" },
  "babbage-002": { dark: "#a5eda3", light: "#277729" },
  "o1": { dark: "#f2d320", light: "#846700" },
  "o1-mini": { dark: "#d3de98", light: "#687428" },
  "o1-pro": { dark: "#f6b952", light: "#955900" },
  "o3": { dark: "#fcd617", light: "#896500" },
  "o3-mini": { dark: "#f9d361", light: "#885e11" },
  "o3-pro": { dark: "#e7d69e", light: "#786120" },
  "o3-deep-research": { dark: "#6aaefd", light: "#1867a6" },
  "o4-mini": { dark: "#b5d4f0", light: "#476892" },
  "o4-mini-deep-research": { dark: "#ef97f2", light: "#95369b" },
  "gpt-image-1": { dark: "#77cbef", light: "#166f97" },
  "gpt-image-1-mini": { dark: "#a6d8e9", light: "#326c80" },
  "gpt-image-1.5": { dark: "#d4bac8", light: "#865373" },
  "chatgpt-image-latest": { dark: "#b0caf3", light: "#4866a2" },
  "gpt-image-2": { dark: "#d8ad63", light: "#8d4f24" },
  "gpt-image-2.5-sunburst": { dark: "#fd8ab3", light: "#ad315e" },
  "gpt-image-2.5-flare": { dark: "#688fff", light: "#0349d9" },
  "gpt-image-2.6-sunburst": { dark: "#fdacca", light: "#9c426c" },
  "gpt-image-2.6-flare": { dark: "#90afff", light: "#3856bd" },
  "text-embedding-3-large": { dark: "#f09309", light: "#9b5500" },
  "text-embedding-3-small": { dark: "#f06da3", light: "#ae235d" },
  "text-embedding-ada-002": { dark: "#bec1c4", light: "#595a5a" },
  "chat-latest": { dark: "#ffb893", light: "#96482b" },
  "codex-auto-review": { dark: "#93baed", light: "#406099" },
  "guardian": { dark: "#c5dbff", light: "#486184" },
  "gpt-5.6": { dark: "#e37b53", light: "#a34228" },
  "daybreak-blue-latest": { dark: "#55b7f3", light: "#0067a5" },
  "daybreak-red-latest": { dark: "#ff6868", light: "#b4242f" },
};

export type ReportModelRow = WhamAnalytics["byModel"][number] & {
  localTokens: number;
  localBreakdown: TokenBreakdown;
  localCostUsd: number;
  reasoningEfforts: LocalReasoningUsage[];
  serviceTiers: LocalServiceTierUsage[];
  source: "local" | "local+cloud" | "cloud";
};

export function buildReportModelRows(dataset: UsageDataset): ReportModelRow[] {
  const cloudRows = dataset.analytics?.byModel ?? [];
  const cloudByModel = new Map(cloudRows.map((row) => [row.model, row]));
  const localRows = dataset.local.modelUsage.map((usage): ReportModelRow => {
    const cloud = cloudByModel.get(usage.model);

    return {
      model: usage.model,
      credits: cloud?.credits ?? 0,
      turns: cloud?.turns ?? 0,
      threads: cloud?.threads ?? 0,
      users: cloud?.users ?? 0,
      localTokens: usage.breakdown.totalTokens,
      localBreakdown: usage.breakdown,
      localCostUsd: usage.costUsd,
      reasoningEfforts: usage.reasoningEfforts,
      serviceTiers: usage.serviceTiers,
      source: cloud ? "local+cloud" : "local",
    };
  });
  const localModels = new Set(dataset.local.modelUsage.map((row) => row.model));
  const cloudOnlyRows = cloudRows
    .filter((row) => !localModels.has(row.model))
    .map((row): ReportModelRow => ({
      ...row,
      localTokens: 0,
      localBreakdown: {
        totalTokens: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
      },
      localCostUsd: 0,
      reasoningEfforts: [],
      serviceTiers: [],
      source: "cloud",
    }));

  return [...localRows, ...cloudOnlyRows];
}

export function renderReportHtml(
  dataset: UsageDataset,
  sections: readonly ReportSection[] = REPORT_SECTIONS,
  combined = dataset.platform ? buildCombinedPlatformUsage(dataset) : undefined,
  pricingCatalog?: ModelCatalog,
): string {
  const enabled = (section: ReportSection) => sections.includes(section);
  const breakdownEnabled = [
    "models",
    "surfaces",
    "skills",
    "thinking",
    "mode",
    "cyber",
    "token",
    "input",
    "output",
  ].some((section) => enabled(section as ReportSection));
  const breakdownExportEnabled = [
    "models",
    "surfaces",
    "skills",
    "thinking",
    "mode",
    "cyber",
    "token",
    "input",
    "output",
  ].every((section) => enabled(section as ReportSection));
  const attributionEnabled = ["feature", "history-model", "history-surface", "turn"].some(
    (section) => enabled(section as ReportSection),
  );
  const limitsEnabled = ["limits-feature", "limits-model", "limits-surface", "limits-turn"].some(
    (section) => enabled(section as ReportSection),
  );
  const balances = enabled("plan-balance") ? planBalanceSources(dataset.analytics) : [];
  const balanceWindows = [300, 10080].filter((minutes) => balances.some(({ history }) => history.windowMinutes === minutes));
  const planViews = [
    ["plan-balance", "balance", "Recent plan usage"],
    ["limits-feature", "feature", "Allowance by feature"],
    ["limits-model", "model", "Allowance by model"],
    ["limits-surface", "surface", "Allowance by surface"],
    ["limits-turn", "turn", "Allowance by turn start"],
    ["headroom", "headroom", "Local plan headroom"],
    ["context", "context", "Context pressure"],
    ["credits", "credits", "Credit balances"],
  ] as const;
  const toolViews = [
    ["tool-plugins", "pluginActivity", "plugins", "Plugins called"],
    ["tool-skills", "skillActivity", "skills", "Skills used"],
    ["tools-local", "localToolActivity", "local", "Local tool calls"],
  ] as const;
  const enabledTools = toolViews.filter(([section]) => enabled(section));
  const enabledPlan = planViews.filter(([section]) => enabled(section));
  if (!balanceWindows.length && enabledPlan[0]?.[0] === "plan-balance" && enabledPlan.length > 1)
    enabledPlan.push(enabledPlan.shift()!);
  const auditSections = LOCAL_AUDIT_REPORT_SECTIONS.filter(([section]) => enabled(section));
  const sectionsJson = JSON.stringify(sections).replaceAll("</", "<\\/");
  const embedded: any = {
    ...dataset,
    local: { ...dataset.local, coverage: { ...dataset.local.coverage } },
  };
  const additions = Object.values(combined?.contributions ?? {});
  const includesPlatformUsage = additions.some(
    (day) => day.breakdown.totalTokens !== 0 || day.billedCostUsd !== undefined,
  );
  const includesPlatformCost = additions.some((day) => day.billedCostUsd !== undefined);
  if (combined) {
    embedded.daily = combined.daily;
    if (enabled("roi"))
      embedded.roiDaily = dataset.daily.map(({ date, estimatedCostUsd }) => ({
        date,
        estimatedCostUsd,
      }));
    embedded.platformWithheld = combined.withheldDates;
  }
  const auditKinds = new Set(auditSections.map(([, kind]) => kind as string));
  if (enabled("speed")) auditKinds.add("assistant-message-coverage");
  if (enabled("context")) auditKinds.add("compaction");
  if (enabled("tools-local")) auditKinds.add("turn");
  const threadNumbers = new Map<string, string>();
  const threadNumber = (id: string) => {
    let number = threadNumbers.get(id);
    if (!number) {
      number = String(threadNumbers.size + 1);
      threadNumbers.set(id, number);
    }
    return number;
  };
  const turnNumbers = new Map<string, string>();
  const modelCatalog = enabled("turn-timing")
    ? (pricingCatalog ?? createModelCatalog())
    : undefined;
  const modelAliases = new Map<string, string>();
  const auditFactGroups = new Map<string, AuditFact[]>();
  const observedAuditDates = new Set<string>();
  for (const [index, fact] of (dataset.local.auditFacts ?? []).entries()) {
    if (!auditKinds.has(fact.kind)) continue;
    const copy = { ...fact, id: String(index) };
    if (copy.threadId) copy.threadId = threadNumber(copy.threadId);
    if ("turnId" in copy) {
      const key = `${copy.threadId} ${copy.turnId}`;
      if (!turnNumbers.has(key)) turnNumbers.set(key, String(turnNumbers.size + 1));
      copy.turnId = turnNumbers.get(key)!;
    }
    if (modelCatalog && copy.kind === "turn" && copy.model) {
      const key = `${copy.date} ${copy.model}`;
      if (!modelAliases.has(key))
        modelAliases.set(key, resolveModelAt(modelCatalog, copy.model, copy.date));
      copy.model = modelAliases.get(key)!;
    }
    const group = auditFactGroups.get(copy.kind) ?? [];
    group.push(copy);
    auditFactGroups.set(copy.kind, group);
    observedAuditDates.add(copy.date);
  }
  embedded.local.auditFacts = undefined;
  const auditDataMarkup = [...auditFactGroups]
    .map(
      ([kind, facts]) =>
        `<script id="audit-data-${kind}" type="application/json">${JSON.stringify(facts).replaceAll("</", "<\\/")}</script>`,
    )
    .join("\n  ");
  embedded.local.delegationEdges = enabled("delegation")
    ? (dataset.local.delegationEdges ?? []).map(({ parentThreadId, childThreadId }) => ({
        parentThreadId: threadNumber(parentThreadId),
        childThreadId: threadNumber(childThreadId),
      }))
    : [];
  if (enabled("delegation") || enabled("activity")) {
    const formatter = enabled("activity") ? auditHourFormatter(dataset.timezone) : undefined;
    const grouped = new Map<string, AuditTokenEvent>();
    for (const { timestamp, date, threadId, breakdown } of dataset.local.events ?? []) {
      if (
        !threadId ||
        !Number.isFinite(breakdown.totalTokens) ||
        breakdown.totalTokens < 0 ||
        (!formatter && !breakdown.totalTokens)
      )
        continue;
      const id = threadNumber(threadId);
      const hourOfWeek = formatter ? auditHourOfWeek(timestamp, formatter) : undefined;
      const key = `${date} ${id} ${hourOfWeek ?? ""}`;
      const point = grouped.get(key) ?? {
        date,
        threadId: id,
        hourOfWeek,
        breakdown: { totalTokens: 0 },
      };
      point.breakdown.totalTokens += breakdown.totalTokens;
      grouped.set(key, point);
    }
    embedded.auditEvents = [...grouped.values()];
  }
  const platformSources = enabled("platform") ? platformSnapshots(dataset) : [];
  const reportPlatformSources = platformSources.map((source) =>
    summarizePlatformForReport(source, pricingCatalog),
  );
  embedded.platform = reportPlatformSources[0];
  embedded.platformSources =
    reportPlatformSources.length > 1 ? reportPlatformSources.slice(1) : undefined;
  if (embedded.local.timingSamples) {
    embedded.local.timingSamples = enabled("speed")
      ? embedded.local.timingSamples.map(({ id, ...sample }: { id: string }) => sample)
      : undefined;
  }
  if (!enabled("credits")) embedded.externalCreditBalances = undefined;
  embedded.local.threads = [];
  embedded.local.modelUsage = [];
  const cyberTotals = new Map<
    string,
    { date: string; model: string; cyberAccessProgram?: string; breakdown: { totalTokens: number } }
  >();
  if (enabled("cyber")) {
    for (const { date, model, cyberAccessProgram, breakdown } of dataset.local.events ?? []) {
      const key = JSON.stringify([date, model, cyberAccessProgram ?? "standard"]);
      const row = cyberTotals.get(key) ?? {
        date,
        model,
        cyberAccessProgram,
        breakdown: { totalTokens: 0 },
      };
      row.breakdown.totalTokens += breakdown.totalTokens;
      cyberTotals.set(key, row);
    }
  }
  embedded.local.events = [...cyberTotals.values()];
  embedded.local.capabilityEvents = enabled("skills")
    ? embedded.local.capabilityEvents.map((event: any) => ({
        date: event.date,
        kind: event.kind,
        name: event.name,
        evidenceType: event.evidenceType,
        confidence: event.confidence,
      }))
    : [];
  embedded.local.parseErrors = [];
  embedded.local.coverage.missingRoots = [];
  embedded.codexHomes = [];
  embedded.sources = [];
  embedded.profile = undefined;
  embedded.authentication = undefined;
  const pruneAnalytics = (source: WhamAnalytics): WhamAnalytics => {
    const analytics = {
      ...source,
      accounts: source.accounts?.map(pruneAnalytics),
      usage: source.usage && { ...source.usage },
    };
    if (!enabled("credits")) {
      analytics.creditBalances = undefined;
      analytics.creditUsageEvents = undefined;
      if (analytics.usage) analytics.usage.credits = undefined;
    }
    analytics.tasks = undefined;
    if (!enabled("chats")) analytics.topChats = undefined;
    if (!attributionEnabled && !enabled("models") && !enabled("surfaces"))
      analytics.dailyTokenUsageBreakdown = undefined;
    if (
      !enabled("messages-model") &&
      !enabled("messages-surface") &&
      !enabled("models") &&
      !enabled("surfaces")
    )
      analytics.workspaceUsageCounts = undefined;
    if (!limitsEnabled) analytics.planLimitHistory = undefined;
    if (!enabled("plan-balance")) analytics.planLimitBalanceHistory = undefined;
    if (!enabled("tool-plugins")) analytics.pluginUsage = undefined;
    if (!enabled("tool-skills")) analytics.skillUsage = undefined;
    return analytics;
  };
  embedded.analytics = dataset.analytics && pruneAnalytics(dataset.analytics);
  const dataJson = JSON.stringify(embedded).replaceAll("</", "<\\/");
  const modelRowsNeeded = ["models", "thinking", "mode", "cyber"].some((section) =>
    enabled(section as ReportSection),
  );
  const modelRowsJson = JSON.stringify(
    modelRowsNeeded ? buildReportModelRows(dataset) : [],
  ).replaceAll("</", "<\\/");
  const paymentsByDate = paymentDateTotals(dataset.payments);
  const paymentsByDateJson = JSON.stringify(paymentsByDate).replaceAll("</", "<\\/");
  const paymentEntryMonths = [
    ...new Set(Object.keys(paymentsByDate).map((date) => date.slice(0, 7))),
  ].sort();
  const codexDates = dataset.daily.map((day) => day.date).sort();
  const platformDates = platformSources
    .flatMap((source) => source.coverage.flatMap(({ from, to }) => [from, to]))
    .sort();
  const balanceDates = [...new Set(balances.flatMap(({ history }) => [
    ...history.points.map((point) => point.observedAt.slice(0, 10)),
    history.capturedAt?.slice(0, 10),
    history.dataAsOf?.slice(0, 10),
  ]).filter((date): date is string => !!date))].sort();
  const reportDates = [
    ...(combined?.daily.map(({ date }) => date) ?? codexDates),
    ...platformDates,
    ...balanceDates.filter((date) => (!dataset.dateRange.from || date >= dataset.dateRange.from) && (!dataset.dateRange.to || date <= dataset.dateRange.to)),
  ];
  const observedDates = [...new Set(observationDates(embedded).concat([...observedAuditDates], balanceDates))];
  const reportRange = rangeForPreset(
    reportDates.length ? reportDates : observedDates,
    "30d",
    paymentEntryMonths,
  );
  const reportFrom = reportRange.from;
  const reportTo = reportRange.to;
  const modelProgressColorsJson = JSON.stringify(MODEL_PROGRESS_COLORS).replaceAll(
    "</",
    "<\\/",
  );
  const theme = dataset.theme;
  const platformViewOptions = reportPlatformSources.map((source) => [
    ...platformViews(source),
    { name: "platform-coverage", label: "Export coverage" },
  ]);
  const platformSourceControl =
    platformSources.length > 1
      ? `<label class="select-control"><select id="platformSource" aria-label="Platform credential source">${platformSources.map((source, index) => `<option value="${index}">${escapeHtml(source.credentialLabel ?? (source.scope ? `Source ${index + 1}` : "Imported exports"))}${index === 0 ? " · overview" : ""}</option>`).join("")}</select>${controlChevron()}</label>`
      : "";
  const platformSection = embedded.platform
    ? `<section class="section"><div class="section-head"><div class="section-title"><h2>API Platform</h2><p class="section-copy">Organization Activity and Cost exports, all dates are UTC</p></div><div class="section-actions">${platformSourceControl}<label class="select-control"><select id="platformView" aria-label="API Platform view">${platformViewOptions[0].map(({ name, label }) => `<option value="${escapeHtml(name)}">${escapeHtml(label)}</option>`).join("")}</select>${controlChevron()}</label></div></div><div id="platformObservations"></div></section>`
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/webp" href="${CODEX_ICON_DATA_URI}">
  <title>Codex usage report</title>
  <style>
    ${cssVars(theme)}
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.45 var(--font-ui);
    }
    main { max-width: 1220px; margin: 0 auto; padding: 28px 24px 42px; }
    header { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; margin-bottom: 24px; }
    .report-title { min-width: 0; }
    .github-link { display: grid; place-items: center; width: 40px; height: 38px; color: var(--muted); border: 1px solid var(--line); border-radius: 6px; background: var(--panel2); }
    .github-link:hover { color: var(--text); border-color: var(--accent2); }
    .github-link svg { width: 20px; height: 20px; }
    h1 { margin: 0; font-size: 28px; letter-spacing: 0; }
    h2 { margin: 0; font-size: 16px; letter-spacing: 0; }
    h3 { margin: 0; font-size: 13px; letter-spacing: 0; color: var(--muted); font-weight: 600; }
    p { margin: 0; color: var(--muted); }
    .toolbar { display: grid; grid-template-columns: repeat(3, minmax(130px, 1fr)); gap: 8px; width: min(100%, 570px); }
    .toolbar > * { min-width: 0; }
    .theme-picker { position: relative; }
    .theme-picker-button { position: relative; width: 100%; height: 38px; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 4px; padding-right: 30px; text-align: left; }
    .theme-picker-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .select-control { position: relative; min-width: 0; }
    .select-control select { width: 100%; height: 38px; appearance: none; padding-right: 30px; }
    .control-chevron { position: absolute; right: 10px; top: 50%; width: 12px; height: 12px; color: var(--muted); pointer-events: none; transform: translateY(-50%); }
    .date-range-control { position: relative; min-width: 0; height: 38px; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 4px; padding: 2px 5px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel2); font-variant-numeric: tabular-nums; }
    .date-boundary { min-width: 0; height: 30px; padding: 3px 4px; overflow: hidden; border: 0; background: transparent; text-overflow: ellipsis; white-space: nowrap; }
    .date-boundary:hover { color: var(--accent2); }
    .date-range-separator { color: var(--muted); }
    .date-range-control > input[type="date"] { position: absolute; width: 1px; height: 1px; margin: 0; padding: 0; opacity: 0; pointer-events: none; }
    .date-range-control > input[type="date"][aria-invalid="true"] { outline: 2px solid var(--warning); }
    .date-entry-coverage { grid-column: 1 / -1; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .toolbar-meta { grid-column: 3; grid-row: 2; display: grid; grid-template-columns: minmax(0, 1fr) 40px; gap: 8px; }
    .theme-picker-popover { position: absolute; z-index: 20; top: calc(100% + 6px); right: 0; width: min(320px, calc(100vw - 32px)); padding: 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); box-shadow: 0 12px 34px rgba(0,0,0,.4); }
    .theme-picker-popover[hidden] { display: none; }
    .theme-search { width: 100%; }
    .theme-options { display: grid; gap: 3px; max-height: 320px; margin-top: 7px; overflow-y: auto; }
    .theme-option { width: 100%; display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 8px; align-items: center; text-align: left; border-color: transparent; background: transparent; }
    .theme-option:hover, .theme-option[data-active="true"] { background: var(--panel2); border-color: var(--line); }
    .theme-option[aria-selected="true"] { border-color: var(--accent); }
    .theme-swatch { width: 14px; height: 14px; border: 1px solid var(--line); border-radius: 50%; }
    .theme-option-copy { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .theme-empty { padding: 10px; color: var(--muted); }
    button, select, input, summary {
      background: var(--panel2);
      border: 1px solid var(--line);
      color: var(--text);
      border-radius: 6px;
      padding: 8px 10px;
      font: inherit;
    }
    button, summary { cursor: pointer; }
    button:hover, summary:hover { border-color: var(--accent2); }
    button:focus-visible, select:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .toggle-control { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 38px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel2); color: var(--text); cursor: pointer; user-select: none; }
    .toggle-control input { width: auto; margin: 0; padding: 0; accent-color: var(--accent); }
.stats { display: grid; grid-template-columns: repeat(5, minmax(150px, 1fr)); gap: 1px; background: var(--line); border: 1px solid var(--line); margin-bottom: 22px; }
    .stat { background: var(--panel); padding: 16px; min-width: 0; }
    .stat strong { display: block; font-size: 22px; margin-bottom: 4px; white-space: nowrap; }
    .stat span { color: var(--muted); text-transform: lowercase; }
    .stat-cost:focus-visible { outline: 2px solid var(--accent2); outline-offset: -2px; }
    .section { border: 1px solid var(--line); background: var(--panel); padding: 18px; margin-bottom: 18px; border-radius: 8px; overflow: auto; }
    main[data-report-loading] .section:not(.notes), .section[data-chart-loading] { position: relative; overflow: hidden; }
    main[data-report-loading] .section:not(.notes) > :not(.section-head), .section[data-chart-loading] > :not(.section-head) { display: none; }
    main[data-report-loading] .section:not(.notes)::after, .section[data-chart-loading]::after {
      content: ""; display: block; height: 128px; border-radius: 5px;
      background: linear-gradient(var(--panel2), var(--panel2)) 0 6px / 36% 12px no-repeat,
        linear-gradient(var(--panel2), var(--panel2)) 0 32px / 96% 18px no-repeat,
        linear-gradient(var(--panel2), var(--panel2)) 0 62px / 75% 18px no-repeat,
        linear-gradient(var(--panel2), var(--panel2)) 0 92px / 84% 18px no-repeat;
    }
    main[data-report-loading] .section:not(.notes)::before, .section[data-chart-loading]::before {
      content: ""; position: absolute; inset: auto 18px 18px; height: 128px; pointer-events: none;
      background: linear-gradient(90deg, transparent, var(--line), transparent) center / 45% 100% no-repeat;
      animation: report-loading 1.6s ease-in-out infinite;
    }
    @keyframes report-loading { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
    @media (prefers-reduced-motion: reduce) { main[data-report-loading] .section:not(.notes)::before, .section[data-chart-loading]::before { display: none; } }
    .section-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; margin-bottom: 12px; }
    .section-title { display: grid; gap: 4px; min-width: 0; }
    .section-copy { color: var(--muted); font-size: 13px; }
    .section-actions { display: flex; gap: 8px; align-items: center; flex: 0 0 auto; }
    .download-menu { position: relative; }
    .download-menu summary { list-style: none; user-select: none; width: 36px; height: 36px; display: grid; place-items: center; padding: 0; }
    .download-menu summary::-webkit-details-marker { display: none; }
    .download-icon { width: 18px; height: 18px; display: block; }
    .download-panel {
      position: absolute;
      right: 0;
      top: calc(100% + 6px);
      z-index: 6;
      display: grid;
      gap: 6px;
      min-width: 96px;
      padding: 8px;
      background: var(--panel2);
      border: 1px solid var(--line);
      border-radius: 8px;
      box-shadow: 0 10px 30px rgba(0,0,0,.35);
    }
    .download-panel button { width: 100%; text-align: left; }
    .subrows { display: grid; gap: 7px; padding-left: 12px; border-left: 1px solid var(--line); }
    .subrow { display: grid; grid-template-columns: minmax(100px, 1fr) auto; gap: 10px; align-items: center; color: var(--muted); font-size: 12px; cursor: help; min-width: 0; }
    .subrow .meter { height: 5px; }
    .model-group { display: grid; gap: 9px; padding-bottom: 12px; border-bottom: 1px solid var(--line); min-width: 0; }
    .model-group.last-model { padding-bottom: 0; border-bottom: 0; }
    .model-details { display: grid; gap: 9px; margin-left: 12px; padding-left: 11px; border-left: 1px solid var(--line); }
    .model-section { display: grid; gap: 7px; }
    .model-section + .model-section { padding-top: 9px; border-top: 1px solid var(--line); }
    .surface-section { padding-top: 14px; border-top: 1px solid var(--line); }
    .capability-section { padding-top: 12px; border-top: 1px solid var(--line); }
    .model-section h4 { margin: 0; color: var(--muted); font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
    .overall-sections { display: grid; gap: 12px; padding-top: 14px; border-top: 1px solid var(--line); }
    .overall-sections .row { font-size: 12px; }
    .composition-stack { display: flex; width: 100%; height: 16px; overflow: hidden; border-radius: 999px; background: var(--panel2); }
    .composition-segment { min-width: 0; height: 100%; cursor: help; }
    .composition-legend { display: grid; gap: 5px; }
    .composition-legend-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 7px; align-items: center; color: var(--muted); font-size: 12px; cursor: help; }
    .composition-swatch { width: 9px; height: 9px; border-radius: 2px; }
    .composition-value { color: var(--text); text-align: right; white-space: nowrap; }
    .dashboard-export { width: 1100px; min-height: 520px; padding: 18px; background: var(--panel); color: var(--text); font: 14px/1.45 var(--font-ui); }
    .heatmap { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 14px); gap: 4px; width: max-content; min-height: 122px; }
    .cell { width: 14px; height: 14px; border-radius: 3px; background: var(--cell0); }
    .cell[data-level="1"] { background: var(--cell1); }
    .cell[data-level="2"] { background: var(--cell2); }
    .cell[data-level="3"] { background: var(--cell3); }
    .cell[data-level="4"] { background: var(--cell4); }
    .cell[data-level="5"] { background: var(--cell5); }
    .legend { display: flex; align-items: center; gap: 6px; color: var(--muted); margin-top: 12px; font-size: 12px; }
    .legend .cell { display: inline-block; }
    svg.chart { display: block; width: 100%; min-width: 720px; height: 330px; }
    .grid { stroke: var(--line); }
    .axis { fill: var(--muted); font-size: 11px; }
    .hit:not(.audit-heatmap-hit) { fill: transparent; pointer-events: all; }
    .hit:not(.audit-heatmap-hit)[data-keyboard-active] { fill: var(--accent); fill-opacity: .12; }
    svg[tabindex]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .chart-screen-reader { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .observation-card + .observation-card { margin-top: 20px; }
    .observation-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 6px; }
    .observation-chart { overflow-x: auto; }
    .observation-chart svg { display: block; width: 100%; min-width: 570px; height: auto; max-height: 310px; }
    .observation-chart :is(#observation-platform-coverage, #observation-local-activity-heatmap) { max-height: none; }
    .audit-view, .local-tool-summary { margin: 8px 0; }
    .analytics-limit-grid[hidden], [data-tool-panel][hidden], [data-audit-delegation-panel][hidden] { display: none; }
    .audit-heatmap-hit.hit[data-keyboard-active] { stroke: var(--text); stroke-width: 2; fill-opacity: 1; }
    .roi-stats { display: grid; grid-template-columns: repeat(4, minmax(150px, 1fr)); gap: 1px; margin-bottom: 14px; overflow: hidden; border: 1px solid var(--line); border-radius: 7px; background: var(--line); }
    .roi-stat { min-width: 0; padding: 12px; background: var(--bg); }
    .roi-stat strong { display: block; margin-bottom: 3px; font-size: 20px; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .roi-stat span { color: var(--muted); }
    .roi-status { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; color: var(--muted); }
    .roi-status-dot { width: 9px; height: 9px; border-radius: 50%; background: #f1fa8c; }
    .roi-message { margin-bottom: 12px; }
    .roi-legend { display: flex; gap: 18px; align-items: center; margin-top: 8px; color: var(--muted); font-size: 12px; }
    .roi-legend span { display: inline-flex; gap: 6px; align-items: center; }
    .roi-legend i { width: 18px; height: 3px; border-radius: 999px; }
    .roi-spend-line, .roi-value-line, .roi-percent-line { fill: none; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
    .roi-spend-line { stroke: #ff5555; }
    .roi-value-line { stroke: #50fa7b; }
    .roi-percent-line { stroke: #f1fa8c; stroke-opacity: .55; }
    .roi-spend-dot { fill: #ff5555; }
    .roi-value-dot { fill: #50fa7b; }
    .roi-percent-dot { fill: #f1fa8c; fill-opacity: .55; }
    .roi-percent-axis { fill: #f1fa8c; }
    .roi-equal-dot { fill: #f1fa8c; }
    .breakdown-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; align-items: start; }
    .breakdown-sidebar { display: grid; gap: 14px; min-width: 0; }
    .breakdown-panel { border: 1px solid var(--line); border-radius: 8px; padding: 12px; background: var(--bg); min-width: 0; overflow: hidden; }
    .rows { display: grid; gap: 10px; margin-top: 12px; }
    .row { display: grid; grid-template-columns: minmax(120px, 1fr) auto; gap: 12px; align-items: center; }
    .row[data-tip] { cursor: help; }
    .row-label { min-width: 0; overflow-wrap: anywhere; }
.row-value { color: var(--text); font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
    .surface-row { grid-template-columns: minmax(88px, .8fr) minmax(0, 1.2fr); }
    .surface-value { display: flex; min-width: 0; flex-wrap: wrap; justify-content: flex-end; gap: 0 .35em; line-height: 1.35; white-space: normal; }
    .surface-value > span { white-space: nowrap; }
    .meter { grid-column: 1 / -1; height: 7px; border-radius: 999px; background: var(--panel2); overflow: hidden; }
    .meter span { display: block; height: 100%; border-radius: inherit; background: var(--accent); }
    .task-list { display: grid; gap: 9px; margin-top: 12px; }
    .task-item { border-top: 1px solid var(--line); padding-top: 9px; display: grid; gap: 2px; }
    .task-item:first-child { border-top: 0; padding-top: 0; }
    .task-title { overflow-wrap: anywhere; }
    .task-meta { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
    .environment-list { display: flex; flex-wrap: wrap; gap: 4px 10px; }
    .tooltip {
      position: fixed;
      z-index: 10;
      pointer-events: none;
      background: var(--panel2);
      border: 1px solid var(--line);
      color: var(--text);
      padding: 9px 10px;
      border-radius: 6px;
      width: max-content;
      max-width: min(390px, calc(100vw - 24px));
      overflow-wrap: anywhere;
      box-shadow: 0 10px 30px rgba(0,0,0,.35);
      display: none;
      white-space: pre-line;
    }
    .notes { color: var(--muted); display: grid; gap: 6px; }
    .analytics-bars { display: flex; align-items: end; gap: 3px; height: 190px; padding: 8px 0 0; border-bottom: 1px solid var(--line); overflow-x: auto; }
    .analytics-bars-dense { gap: 1px; }
    .analytics-bars-dense .analytics-day { min-width: 2px; }
    .analytics-day { display: flex; flex: 1 1 0; min-width: 4px; height: 100%; align-items: end; padding: 0; border: 0; border-radius: 3px 3px 0 0; background: transparent; }
    .analytics-day:hover, .analytics-day.selected { background: var(--panel2); outline: 1px solid var(--accent2); }
    .analytics-day-muted { opacity: .27; }
    .analytics-day-muted:hover { opacity: .7; }
    .analytics-day-stack { display: flex; flex-direction: column-reverse; width: 100%; overflow: hidden; border-radius: 3px 3px 0 0; }
    .analytics-day-stack span { display: block; width: 100%; }
    .analytics-day-stack .analytics-segment-muted { opacity: .18; }
    .analytics-chart-title { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
    .analytics-chart-title span, .analytics-axis { color: var(--muted); font-size: 12px; }
    .analytics-axis { display: flex; justify-content: space-between; margin-top: 4px; }
    .analytics-legend { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 9px 18px; margin-top: 16px; }
    .analytics-legend-item { display: grid; grid-template-columns: 4px minmax(0, 1fr) auto; gap: 9px; align-items: center; min-width: 0; border: 0; border-radius: 4px; background: transparent; color: var(--text); font: inherit; text-align: left; padding: 4px 6px; cursor: pointer; }
    .analytics-legend-item:hover, .analytics-legend-item:focus-visible { background: var(--panel2); outline: 1px solid var(--accent2); }
    .analytics-legend-muted { opacity: .3; }
    .analytics-legend-item i { height: 32px; border-radius: 2px; }
    .analytics-legend-item span { color: var(--muted); overflow-wrap: anywhere; }
    .analytics-limit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
    .plan-actions { flex-wrap: wrap; }
    #planBalances svg[tabindex] { min-width: 0; }
    #planBalances .observation-card { position: relative; }
    #planBalances .download-menu { position: absolute; right: 0; top: 0; }
    #planBalances .download-panel { left: auto; right: 0; }
    #planBalances .hit[data-bar-index] { cursor: pointer; }
    #planBalances svg:has(.hit[data-keyboard-active]) .balance-bar:not(:has([data-keyboard-active])),
    #planBalances svg:not(:has(.hit[data-keyboard-active])):has(.hit[data-bar-index]:hover) .balance-bar:not(:hover) { opacity: .5; }
    .analytics-limit-grid > div { min-width: 0; }
    .analytics-period, .analytics-chat { border: 1px solid var(--line); border-radius: 5px; margin-top: 6px; }
    .analytics-period summary, .analytics-chat summary { display: flex; justify-content: space-between; gap: 12px; border: 0; background: var(--panel2); }
    .analytics-period-body, .analytics-chat-details { display: grid; gap: 7px; padding: 10px; }
    .analytics-limit-row { display: flex; justify-content: space-between; gap: 12px; }
    .analytics-limit-row span { color: var(--muted); }
    .analytics-table-head, .analytics-chat summary { display: grid; grid-template-columns: minmax(0, 1fr) 150px 100px; gap: 12px; }
    .analytics-table-head { color: var(--muted); padding: 8px; }
    .analytics-chat summary strong, .analytics-table-head span:not(:first-child) { text-align: right; }
    .analytics-chat summary > span, .analytics-chat summary > strong, .analytics-table-head > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .analytics-chat summary > strong { font-variant-numeric: tabular-nums; }
    .analytics-chat-details { color: var(--muted); }
    .analytics-show-more { margin-top: 10px; }
    .analytics-two-charts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; }
    .analytics-two-charts > div + div { border-top: 1px solid var(--line); padding-top: 22px; }
    .analytics-subchart-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 8px; }
    @media (max-width: 600px) { .analytics-table-head, .analytics-chat summary { grid-template-columns: minmax(0, 1fr) 90px 70px; gap: 4px; font-size: 12px; } }
    .warning { color: var(--warning); }
    .diagnostics { border-top: 1px solid var(--line); padding-top: 8px; }
    .diagnostics summary { width: fit-content; }
    .diagnostics ol { margin: 8px 0 0; padding-left: 24px; }
    .diagnostics li { margin: 4px 0; overflow-wrap: anywhere; font-family: var(--font-code); font-size: 12px; }
    @media (max-width: 900px) {
      header { display: block; }
      .toolbar { margin-top: 14px; }
      .theme-picker-popover { right: auto; left: 0; }
      .stats { grid-template-columns: repeat(2, minmax(140px, 1fr)); }
      .roi-stats { grid-template-columns: repeat(2, minmax(140px, 1fr)); }
      .section-head { display: grid; }
      .section-actions { justify-content: flex-start; }
      .download-panel { right: auto; left: 0; }
      .breakdown-grid { grid-template-columns: 1fr; min-width: 0; }
    }
    @media (max-width: 620px) {
      main { padding-inline: 16px; }
      .toolbar { grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
      .theme-picker, .toolbar-meta { grid-column: 1 / -1; }
      .toolbar-meta { grid-row: auto; }
    }
  </style>
</head>
<body>
  <main id="report" data-report-loading aria-busy="true">
    <p id="reportLoadingStatus" class="chart-screen-reader" role="status">Loading report charts</p>
    <header>
      <div class="report-title">
        <h1>Codex usage report</h1>
        <p>Generated at ${escapeHtml(formatGeneratedAt(dataset.generatedAt, dataset.timezone))} (${escapeHtml(dataset.timezone)})</p>
      </div>
      <div class="toolbar">
        <div id="themePicker" class="theme-picker">
          <button id="themePickerButton" class="theme-picker-button" type="button" aria-haspopup="listbox" aria-expanded="false">Theme :<span id="themePickerLabel" class="theme-picker-label">${escapeHtml(dataset.themeChoice)}</span>${controlChevron()}</button>
          <div id="themePickerPopover" class="theme-picker-popover" hidden>
            <input id="themeSearch" class="theme-search" type="search" role="combobox" aria-label="Search themes" aria-controls="themeOptions" aria-expanded="false" aria-autocomplete="list" autocomplete="off" placeholder="Search themes">
            <div id="themeOptions" class="theme-options" role="listbox" aria-label="Themes"></div>
          </div>
        </div>
        <label class="select-control"><select id="mode" aria-label="Chart time mode"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="cumulative">Cumulative</option></select>${controlChevron()}</label>
        <label class="select-control"><select id="chartStyle" aria-label="Chart style"><option value="auto">Auto chart</option><option value="bar">Bar</option><option value="area">Line/area</option></select>${controlChevron()}</label>
        <label class="select-control"><select id="rangePreset" aria-label="Report date range"><option value="7d">7d</option><option value="30d" selected>30d</option><option value="90d">90d</option><option value="all">All time</option><option value="custom" hidden>Custom</option></select>${controlChevron()}</label>
        ${dateRangeControl(reportFrom, reportTo)}
        ${dateEntryCoverage(codexDates, paymentEntryMonths, platformDates, balanceDates)}
        <div class="toolbar-meta"><label class="toggle-control"><input id="rawCounts" type="checkbox">Exact counts</label>${githubLink()}</div>
      </div>
    </header>

    <section class="stats"${enabled("summary") ? "" : " hidden"}>
      ${
        includesPlatformUsage && combined
          ? stat(
              "reported tokens",
              combined.daily.reduce((sum, day) => sum + day.totalTokens, 0),
            )
          : stat("lifetime tokens", dataset.summary.lifetimeTokens)
      }
      ${stat("cached input tokens", dataset.summary.cachedInputTokens + additions.reduce((sum, day) => sum + day.breakdown.cachedInputTokens, 0))}
      ${stat("local enriched tokens", dataset.summary.localKnownTokens)}
      ${stat("peak day", combined?.daily.reduce((peak, day) => Math.max(peak, day.totalTokens), 0) ?? dataset.summary.peakDailyTokens)}
      ${stat("backend-only tokens", dataset.summary.unattributedTokens)}
      ${
        includesPlatformCost
          ? costStat(
              dataset.summary.estimatedCostUsd,
              additions.reduce((sum, day) => sum + (day.billedCostUsd ?? 0), 0),
            )
          : stat("estimated API cost", dataset.summary.estimatedCostUsd, "money")
      }
      ${stat("API-equivalent cache savings", dataset.summary.cacheSavingsUsd, "money")}
      ${stat("local sessions", dataset.local.distinctSessions)}
      ${stat("longest turn", dataset.summary.longestRunningTurnSec ?? 0, "duration")}
      ${stat("dashboard turns", dataset.analytics?.totals?.turns ?? 0)}
    </section>

    <section class="section"${enabled("intensity") || enabled("activity") ? "" : " hidden"}>
      <div class="section-head">
        <div class="section-title">
          <h2>Daily intensity</h2>
          <p id="activityConcentration" class="section-copy"></p>
        </div>
        <div class="section-actions">
          ${enabled("activity") && enabled("intensity") ? `<label class="select-control"><select id="heatmapView" aria-label="Heatmap view"><option value="daily">Usage by date</option><option value="local">Local usage by weekday and hour</option></select>${controlChevron()}</label>` : ""}
          ${enabled("intensity") ? `<span id="dailyIntensityDownload">${downloadMenu("heatmap")}</span>` : ""}
          ${enabled("activity") ? '<span id="localIntensityDownload" hidden></span>' : ""}
        </div>
      </div>
      ${enabled("intensity") ? '<div id="dailyIntensity"><div id="heatmap" class="heatmap" aria-label="Daily token intensity heatmap"></div><div class="legend">Less <span class="cell" data-level="0"></span><span class="cell" data-level="1"></span><span class="cell" data-level="2"></span><span class="cell" data-level="3"></span><span class="cell" data-level="4"></span><span class="cell" data-level="5"></span> More</div></div>' : ""}
      ${enabled("activity") ? '<div id="audit-activity" hidden></div>' : ""}
    </section>

    <section class="section"${enabled("trend") ? "" : " hidden"}>
      <div class="section-head">
        <div class="section-title">
          <h2>Usage trend</h2>
          <p id="trendHint" class="section-copy">${includesPlatformUsage ? "Includes Codex and measured Platform usage, hover for source totals and cost per million tokens" : "Hover a period to inspect usage, estimated API cost and cost per million tokens"}</p>
          ${combined?.withheldDates.length ? '<p id="platformOverlap" class="section-copy" hidden></p>' : ""}
        </div>
        <div class="section-actions">${downloadMenu("chart")}</div>
      </div>
      <svg id="chart" class="chart" role="group" tabindex="0" aria-label="${includesPlatformCost ? "Token usage and combined cost" : "Token usage and estimated API cost"}" aria-describedby="trendHint chartKeyboardHint"></svg>
    </section>

    ${enabled("speed") ? '<section class="section"><div class="section-head"><div class="section-title"><h2>Token speed</h2><p class="section-copy">Rates and sample counts from timed local Codex records, cumulative view shows the running duration-weighted rate</p></div></div><div id="speedObservations"></div></section>' : ""}


    <section class="section"${enabled("roi") ? "" : " hidden"}>
      <div class="section-head">
        <div class="section-title">
          <h2>Return on investment</h2>
          <p class="section-copy">ChatGPT payments count in full on their payment date, month-only amounts use the first of the month</p>
          <p class="section-copy">The monthly chart includes activity from the first day of the start month through the selected end date</p>
          ${dataset.authentication?.homes.some((home) => home.mode === "api-key") ? '<p class="section-copy">API-key usage is estimated from local history, API-platform payments are not included</p>' : ""}
        </div>
        <div class="section-actions">${downloadMenu("roi")}</div>
      </div>
      <p id="roiUnavailable" class="roi-message warning" hidden>Payment history unavailable, provide --payments-json or generate with live payment API access</p>
      <p id="roiPartial" class="roi-message warning" hidden>Payment history is partial, known values may be incomplete</p>
      <div id="roiContent">
        <div class="roi-stats">
      <div class="roi-stat"><strong id="roiPaid">-</strong><span>Amount paid</span></div>
      <div class="roi-stat"><strong id="roiValue">-</strong><span>Estimated API value</span></div>
      <div class="roi-stat"><strong id="roiCoverage">-</strong><span>Value coverage</span></div>
      <div class="roi-stat"><strong id="roiPercent">-</strong><span>Conventional ROI</span></div>
        </div>
        <div id="roiStatus" class="roi-status"><span id="roiStatusDot" class="roi-status-dot"></span><span id="roiStatusText">Waiting for selected range</span></div>
        <svg id="roiChart" class="chart" role="img" aria-label="Subscription spend and API-equivalent value by month"></svg>
        <div class="roi-legend"><span><i style="background:#ff5555"></i>Amount paid</span><span><i style="background:#50fa7b"></i>Estimated API value</span><span><i style="background:#f1fa8c"></i>Conventional ROI curve</span></div>
      </div>
    </section>

    ${platformSection}

    ${attributionEnabled ? `<section class="section"><div class="section-head"><div class="section-title"><h2>Total usage history</h2><p class="section-copy">Daily attributed usage, grouped by the selected dimension, shares use each day's attribution total</p></div><div class="section-actions"><label class="select-control"><select id="attributionDimension" aria-label="Total usage grouping">${enabled("feature") ? '<option value="feature">By feature</option>' : ""}${enabled("history-model") ? '<option value="model">By model</option>' : ""}${enabled("history-surface") ? '<option value="surface">By surface</option>' : ""}${enabled("turn") ? '<option value="turn">By turn start</option>' : ""}</select>${controlChevron()}</label>${downloadMenu("analytics-attribution")}</div></div><div id="attributionHistory"></div></section>` : ""}

    ${enabledTools.length ? `<section class="section"><div class="section-head"><div class="section-title"><h2>Tool activity</h2><p id="toolActivityHint" class="section-copy"></p></div><div class="section-actions"><label class="select-control"><select id="toolActivityView" aria-label="Tool activity view">${enabledTools.map(([, , key, label]) => `<option value="${key}">${label}</option>`).join("")}</select>${controlChevron()}</label>${enabledTools.map(([, , key, label]) => `<span data-tool-download="${key}"${key === enabledTools[0][2] ? "" : " hidden"}>${chartDownloadMenu(`analytics-${key === "local" ? "local-tool" : key === "plugins" ? "plugin" : "skill"}`, label)}</span>`).join("")}</div></div>${enabledTools.map(([, id, key]) => `<div data-tool-panel="${key}" ${key === enabledTools[0][2] ? "" : "hidden"}>${key === "local" ? '<p id="localToolSummary" class="section-copy local-tool-summary"></p>' : ""}<div id="${id}"></div></div>`).join("")}</section>` : ""}

    ${enabled("messages-model") || enabled("messages-surface") ? `<section class="section"><div class="section-head"><div class="section-title"><h2>Messages</h2><p class="section-copy">Daily turns reported by the account analytics API</p></div><div class="section-actions"><label class="select-control"><select id="messagesDimension" aria-label="Messages grouping">${enabled("messages-model") ? '<option value="model">By model</option>' : ""}${enabled("messages-surface") ? '<option value="surface">By surface</option>' : ""}</select>${controlChevron()}</label>${downloadMenu("analytics-messages")}</div></div><div id="messagesHistory"></div></section>` : ""}

    ${enabled("delegation") ? `<section class="section"><div class="section-head"><div class="section-title"><h2>Delegation</h2><p class="section-copy">Root chats and their descendants, grouped from local session records</p></div><div class="section-actions"><label class="select-control"><select id="delegationView" aria-label="Delegation view"><option value="tokens">Tokens by root chat</option><option value="fan-out">Direct children per root chat</option></select>${controlChevron()}</label></div></div><div id="audit-delegation"></div></section>` : ""}

    ${enabledPlan.length ? `<section class="section"><div class="section-head"><div class="section-title"><h2>Plan usage history</h2><p id="planViewHint" class="section-copy"></p></div><div class="section-actions plan-actions"><label class="select-control"><select id="limitDimension" aria-label="Plan usage view">${enabledPlan.map(([, key, label]) => `<option value="${key}">${label}</option>`).join("")}</select>${controlChevron()}</label>${balanceWindows.length > 1 ? `<label class="select-control" id="planWindowControl"><select id="planWindow" aria-label="Plan limit window"><option value="300">5-hour</option><option value="10080">Weekly</option></select>${controlChevron()}</label>` : ""}</div></div>${enabled("plan-balance") ? '<div id="planBalances"></div>' : ""}${limitsEnabled ? '<div id="accountLimits" class="analytics-limit-grid"><div id="fiveHourLimits"></div><div id="weeklyLimits"></div></div>' : ""}${enabled("context") ? '<div id="audit-context" hidden></div>' : ""}${enabled("headroom") ? '<div id="audit-headroom" hidden></div>' : ""}${enabled("credits") ? '<div id="creditObservations" hidden></div>' : ""}</section>` : ""}

    ${enabled("chats") ? '<section class="section"><div class="section-head"><div class="section-title"><h2>Top chats</h2><p class="section-copy">Recent local chats ranked by account plan usage, chat titles may contain personal information</p></div></div><div id="topChats"></div></section>' : ""}

    <section class="section"${breakdownEnabled ? "" : " hidden"}>
      <div class="section-head">
        <div class="section-title">
          <h2>Usage breakdown</h2>
          <p class="section-copy">${includesPlatformUsage ? "Codex and attributed Platform model usage, with matching WHAM and surface activity" : "Local model usage enriched with matching WHAM metrics and surface activity"}</p>
        </div>
        <div class="section-actions breakdown-actions">${breakdownExportEnabled ? downloadMenu("dashboard") : ""}</div>
      </div>
      <div id="analyticsBreakdown" class="breakdown-grid"></div>
    </section>

    <section class="section notes"${enabled("details") ? "" : " hidden"}>
      <div><strong>Data sources :</strong> ${escapeHtml(dataset.sourceMode)}, profile API ${dataset.profile?.endpoint ? `from ${escapeHtml(dataset.profile.endpoint)}` : "not used"}, analytics ${dataset.analytics?.fetched ? "requested from wham dashboard APIs" : "not fetched live"}</div>
      <div><strong>Local enrichment :</strong> ${dataset.local.tokenEvents} ${pluralize("token event", dataset.local.tokenEvents)} from ${dataset.local.rolloutFiles} ${pluralize("rollout file", dataset.local.rolloutFiles)}, ${dataset.local.sqliteThreads} ${pluralize("SQLite thread row", dataset.local.sqliteThreads)} across ${dataset.local.sqliteDatabases} ${pluralize("SQLite database", dataset.local.sqliteDatabases)}, ${dataset.codexHomes.length} .codex ${pluralize("source", dataset.codexHomes.length)}</div>
      <div><strong>Portable sources :</strong> ${sourceSummary(dataset)}</div>
      <div><strong>Local coverage :</strong> ${coverageSummary(dataset)}</div>
      <div><strong>Attribution completeness/certainty :</strong> ${attributionSummary(dataset)}</div>
      <div><strong>Parser cache :</strong> v${dataset.local.cache.version}, ${dataset.local.cache.hits} ${pluralize("hit", dataset.local.cache.hits)}, ${dataset.local.cache.misses} ${dataset.local.cache.misses === 1 ? "miss" : "misses"}, ${dataset.local.cache.invalidations} ${pluralize("invalidation", dataset.local.cache.invalidations)}, ${compactNumber(dataset.local.cache.reusedBytes)} reused bytes</div>
      <div id="themeNote"><strong>Theme :</strong> <span id="themeNoteValue">${escapeHtml(dataset.themeChoice)} from ${escapeHtml(dataset.theme.source)}</span></div>
      <div><strong>Pricing :</strong> ${escapeHtml(dataset.pricing.source)}${dataset.pricing.estimateModel ? ` using ${escapeHtml(dataset.pricing.estimateModel)} as the explicit missing-model override` : " using the historical primary model for each usage date"}</div>
      ${dataset.local.coverage.status !== "complete" ? `<div class="warning"><strong>Local coverage warning :</strong> output is ${escapeHtml(dataset.local.coverage.status)}, local totals may be incomplete</div>` : ""}
      ${dataset.local.merge.legacyOverlaps > 0 ? `<div class="warning"><strong>Portable overlap warning :</strong> ${dataset.local.merge.legacyOverlaps} legacy aggregate ${pluralize("overlap", dataset.local.merge.legacyOverlaps)} could only be handled conservatively because event identities were unavailable</div>` : ""}
      ${dataset.local.cache.readError ? `<div class="warning"><strong>Parser cache read :</strong> ${escapeHtml(dataset.local.cache.readError)}</div>` : ""}
      ${dataset.local.cache.writeError ? `<div class="warning"><strong>Parser cache write :</strong> ${escapeHtml(dataset.local.cache.writeError)}</div>` : ""}
      ${dataset.profile?.error ? `<div class="warning"><strong>Profile API :</strong> ${escapeHtml(dataset.profile.error)}</div>` : ""}
      ${dataset.analytics?.error ? `<div class="warning"><strong>Analytics API :</strong> ${escapeHtml(dataset.analytics.error)}</div>` : ""}
      ${dataset.pricing.warning ? `<div class="warning"><strong>Pricing :</strong> ${escapeHtml(dataset.pricing.warning)}</div>` : ""}
      ${parseDiagnostics(dataset)}
    </section>
  </main>
  <div id="tooltip" class="tooltip" role="tooltip"></div>
  <p id="chartKeyboardHint" class="chart-screen-reader">Use the left and right arrow keys to inspect the chart's data points</p>
  <div id="chartKeyboardStatus" class="chart-screen-reader" role="status"></div>
  <script id="usage-data" type="application/json">${dataJson}</script>
  ${auditDataMarkup}
  <script id="model-rows" type="application/json">${modelRowsJson}</script>
  <script id="payments-by-date" type="application/json">${paymentsByDateJson}</script>
  <script>
    ${reportRuntimeSource()}
    ${observationRuntimeSource()}
    ${auditSections.length ? auditReportRuntimeSource() : breakdownEnabled ? turnTimingServiceTier.toString() : ""}
    ${enabled("tools-local") ? buildLocalToolActivity.toString() : ""}
    ${embedded.platform ? platformReportRuntimeSource() : ""}
    ${platformSources.length > 1 ? platformSourceArtifactName.toString() : ""}
    ${chartDownloadMenu.toString()}
    function initializeReport() {
    const dataset = JSON.parse(document.getElementById('usage-data').textContent);
    const reportSections = new Set(${sectionsJson});
    const paymentsByDate = JSON.parse(document.getElementById('payments-by-date').textContent);
    const paymentDates = Object.keys(paymentsByDate);
    const platformSources = [dataset.platform, ...(dataset.platformSources || [])];
    const reportDates = ${JSON.stringify([...new Set(reportDates)]).replaceAll("</", "<\\/")};
    const auditSections = ${JSON.stringify(auditSections.map(([, kind]) => kind))};
    const paymentEntryMonths = [...new Set(paymentDates.map(function (date) { return date.slice(0, 7); }))].sort();
    const observedDates = ${JSON.stringify(observedDates).replaceAll("</", "<\\/")};
    const loadedAuditFacts = new Map();
    function auditFacts(kind) {
      if (!loadedAuditFacts.has(kind)) {
        const element = document.getElementById('audit-data-' + kind);
        loadedAuditFacts.set(kind, element ? JSON.parse(element.textContent) : []);
        element?.remove();
      }
      return loadedAuditFacts.get(kind);
    }
    const modeEl = document.getElementById('mode');
    const chartStyleEl = document.getElementById('chartStyle');
    const rangePresetEl = document.getElementById('rangePreset');
    const fromDateButton = document.getElementById('fromDateButton');
    const toDateButton = document.getElementById('toDateButton');
    const fromDateDisplay = document.getElementById('fromDateDisplay');
    const toDateDisplay = document.getElementById('toDateDisplay');
    const fromPickerEl = document.getElementById('fromPicker');
    const toPickerEl = document.getElementById('toPicker');
    const rawCountsEl = document.getElementById('rawCounts');
    const tooltip = document.getElementById('tooltip');
    const chartKeyboardStatus = document.getElementById('chartKeyboardStatus');
    const heatmap = document.getElementById('heatmap');
    const chart = document.getElementById('chart');
    const observationExports = new Map();
    const auditChartExports = new Map();
    const planView = document.getElementById('limitDimension');
    const planWindow = document.getElementById('planWindow');
    const compactPlan = window.matchMedia('(max-width: 660px)');
    const heatmapView = document.getElementById('heatmapView');
    const toolActivityView = document.getElementById('toolActivityView');
    const platformView = document.getElementById('platformView');
    const platformSource = document.getElementById('platformSource');
    const platformViewsBySource = ${JSON.stringify(platformViewOptions).replaceAll("</", "<\\/")};
    const delegationView = document.getElementById('delegationView');
    let turnTiming;
    let timingRange;
    const roiContent = document.getElementById('roiContent');
    const roiUnavailable = document.getElementById('roiUnavailable');
    const roiPartial = document.getElementById('roiPartial');
    const roiPaid = document.getElementById('roiPaid');
    const roiValue = document.getElementById('roiValue');
    const roiCoverage = document.getElementById('roiCoverage');
    const roiPercent = document.getElementById('roiPercent');
    const roiStatus = document.getElementById('roiStatus');
    const roiStatusDot = document.getElementById('roiStatusDot');
    const roiStatusText = document.getElementById('roiStatusText');
    const roiChart = document.getElementById('roiChart');
    const analyticsBreakdown = document.getElementById('analyticsBreakdown');
    let fromDateValue = fromPickerEl.value;
    let toDateValue = toPickerEl.value;
    const themePicker = document.getElementById('themePicker');
    const themePickerButton = document.getElementById('themePickerButton');
    const themePickerLabel = document.getElementById('themePickerLabel');
    const themePickerPopover = document.getElementById('themePickerPopover');
    const themeSearch = document.getElementById('themeSearch');
    const themeOptions = document.getElementById('themeOptions');
    const themeNoteValue = document.getElementById('themeNoteValue');
    let theme = dataset.theme;
    let themeChoice = dataset.themeChoice;
    let filteredThemes = dataset.availableThemes.slice();
    let activeThemeIndex = 0;
    const modelProgressColors = ${modelProgressColorsJson};
    const reasoningEffortOrder = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
    const fallbackProgressColors = [
      { dark: '#67d8ef', light: '#087c94' },
      { dark: '#8b9cff', light: '#4655b8' },
      { dark: '#f6c453', light: '#9a5b00' },
      { dark: '#50d890', light: '#087a46' },
      { dark: '#ff82b2', light: '#b21f67' },
      { dark: '#c49aff', light: '#7446b8' },
      { dark: '#ff9f6e', light: '#a94718' }
    ];
    const renderExtendedAnalytics = (${extendedAnalyticsRuntimeSource()})(dataset, reportSections, function () { return { from: fromDateValue, to: toDateValue }; }, function () { return theme; }, function () { return buildLocalToolActivity(auditFacts('tool').concat(auditFacts('turn')), fromDateValue, toDateValue); }, bindTip, workspaceSurfaceName);

    function progressColor(pair) {
      return themeColorScheme(theme.colors.bg) === 'light' ? pair.light : pair.dark;
    }

    function stableProgressColor(value) {
      let hash = 0;
      const text = String(value || '').toLowerCase();
      for (let index = 0; index < text.length; index++) hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
      return progressColor(fallbackProgressColors[Math.abs(hash) % fallbackProgressColors.length]);
    }

    function cyberProgramColor(program) {
      if (program === 'daybreak_blue') return modelColor('gpt-daybreak-blue-latest');
      if (program === 'daybreak_red') return modelColor('gpt-daybreak-red-latest');
      return stableProgressColor('cyber:standard');
    }

    function modelColor(model) {
      const name = String(model || '').toLowerCase();
      if (modelProgressColors[name]) return progressColor(modelProgressColors[name]);
      const undated = name.replace(/-[0-9]{4}-[0-9]{2}-[0-9]{2}$/, '');
      if (modelProgressColors[undated]) return progressColor(modelProgressColors[undated]);
      if (name.includes('codex')) return progressColor({ dark: '#67d8ef', light: '#087c94' });
      if (name.includes('gpt-image')) return progressColor({ dark: '#c49aff', light: '#7446b8' });
      return stableProgressColor(name);
    }

    function surfaceColor(surface) {
      const name = String(surface || '').toLowerCase();
      if (name.includes('desktop')) return progressColor({ dark: '#8b9cff', light: '#4655b8' });
      if (name.includes('vs code') || name.includes('vscode')) return progressColor({ dark: '#55b7f3', light: '#0067a5' });
      if (name === 'cli' || name.includes('terminal')) return progressColor({ dark: '#50d890', light: '#087a46' });
      if (name.includes('service exec')) return progressColor({ dark: '#ff9f6e', light: '#a94718' });
      if (name.includes('web')) return progressColor({ dark: '#67d8ef', light: '#087c94' });
      if (name.includes('github')) return progressColor({ dark: '#c49aff', light: '#7446b8' });
      return stableProgressColor(name);
    }

    function mixHex(from, to, amount) {
      const left = String(from || '').replace('#', '');
      const right = String(to || '').replace('#', '');
      if (!/^[0-9a-f]{6}$/i.test(left) || !/^[0-9a-f]{6}$/i.test(right)) return theme.colors.accent;
      const channel = function (offset) { return Math.round(parseInt(left.slice(offset, offset + 2), 16) * (1 - amount) + parseInt(right.slice(offset, offset + 2), 16) * amount).toString(16).padStart(2, '0'); };
      return '#' + channel(0) + channel(2) + channel(4);
    }

    function reasoningColor(effort) {
      const normalized = String(effort || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
      if (normalized === 'ultra') return progressColor({ dark: '#b695f3', light: '#7040be' });
      if (normalized === 'persistent') return progressColor({ dark: '#dacaf8', light: '#5f4d7e' });
      const canonical = normalized === 'extra high' ? 'xhigh' : normalized;
      const index = reasoningEffortOrder.indexOf(canonical);
      const weights = [0.24, 0.36, 0.48, 0.60, 0.72, 0.86];
      return mixHex(theme.colors.bg, theme.colors.accent, weights[index < 0 ? 2 : index]);
    }

    function modeColor(mode) {
      if (/ultrafast/i.test(String(mode || ''))) return theme.colors.accent2;
      return /fast|priority/i.test(String(mode || '')) ? theme.colors.accent : mixHex(theme.colors.accent, '#ffffff', 0.20);
    }

    function compositionColor(kind) {
      const series = theme.colors.series || [];
      if (kind === 'input') return series[2] || theme.colors.accent;
      if (kind === 'output') return series[4] || theme.colors.accent2;
      if (kind === 'cached') return series[3] || theme.colors.accent;
      if (kind === 'uncached') return theme.colors.accent;
      if (kind === 'visible') return theme.colors.accent2;
      if (kind === 'reasoning') return series[6] || mixHex(theme.colors.accent, '#ffffff', 0.30);
      return theme.colors.muted;
    }

    function meterWidth(value, maximum) {
      if (!(value > 0)) return '0';
      return 'max(2px, ' + (value / Math.max(1, maximum) * 100) + '%)';
    }

    function exact(value, maximumFractionDigits, minimumFractionDigits) {
      if (!Number.isFinite(value)) {
        return '0';
      }

      const options = { maximumFractionDigits: maximumFractionDigits == null ? 0 : maximumFractionDigits, minimumFractionDigits: minimumFractionDigits == null ? 0 : minimumFractionDigits, useGrouping: true };
      const locales = browserLocales();

      if (locales && typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
        try {
          return new Intl.NumberFormat(locales, options).format(value);
        } catch {}
      }

      return fallbackExact(value, options.maximumFractionDigits, options.minimumFractionDigits);
    }

    function compact(value) {
      if (rawCountsEl && rawCountsEl.checked) {
        return exact(value, 0);
      }

      const abs = Math.abs(value || 0);

      if (abs >= 1000000000) {
        return exact(value / 1000000000, 1) + ' B';
      }

      if (abs >= 1000000) {
        return exact(value / 1000000, 1) + ' M';
      }

      if (abs >= 1000) {
        return exact(value / 1000, 1) + ' K';
      }

      return exact(value || 0, 0);
    }

    function duration(value) {
      if (!Number.isFinite(value) || value <= 0) return 'unavailable';
      let remaining = Math.floor(value);
      const units = [
        ['d', 86400],
        ['h', 3600],
        ['min', 60],
        ['s', 1]
      ];
      const parts = [];
      units.forEach(function (unit) {
        if (parts.length >= 2) return;
        const amount = Math.floor(remaining / unit[1]);
        if (amount > 0) {
          parts.push(exact(amount, 0) + ' ' + unit[0]);
          remaining -= amount * unit[1];
        }
      });
      return parts.join(' ') || 'unavailable';
    }

    function percent(value) {
      const amount = Number.isFinite(value) ? value : 0;
      const locales = browserLocales();

      if (locales && typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
        try {
          return new Intl.NumberFormat(locales, { style: 'percent', maximumFractionDigits: 1 }).format(amount / 100);
        } catch {}
      }

      return fallbackExact(amount, 1, 0) + ' %';
    }

    function signedPercent(value) {
      if (value == null || !Number.isFinite(value)) return 'N/A';
      return (value > 0 ? '+' : '') + percent(value);
    }

    function money(value) {
      const amount = Number.isFinite(value) ? value : 0;
      const digits = Math.abs(amount) < 0.01 && amount !== 0 ? 4 : 2;
      return formatUsd(amount, digits);
    }

    function billedMoney(value) {
      return formatUsd(value, 2);
    }

    function formatUsd(amount, digits) {
      const locales = browserLocales();

      if (locales && typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
        try {
          return new Intl.NumberFormat(locales, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: true }).format(amount);
        } catch {}
      }

      return fallbackExact(amount, digits, digits) + ' $';
    }

    function browserLocales() {
      try {
        if (typeof navigator === 'undefined') return null;
        const languages = Array.isArray(navigator.languages) ? navigator.languages.filter(function (value) { return typeof value === 'string' && value.trim(); }) : [];
        if (languages.length) return languages;
        if (typeof navigator.language === 'string' && navigator.language.trim()) return navigator.language;
      } catch {}

      return null;
    }

    function fallbackExact(value, maximumFractionDigits, minimumFractionDigits) {
      if (typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
        try {
          return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: maximumFractionDigits, minimumFractionDigits: minimumFractionDigits, useGrouping: true }).format(value).replace(/[\\u00a0\\u202f]/g, ' ');
        } catch {}
      }

      const fixed = value.toFixed(maximumFractionDigits);
      const parts = fixed.split('.');
      let fraction = parts[1] || '';
      while (fraction.length > minimumFractionDigits && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
      const integer = parts[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, ' ');
      return fraction ? integer + ',' + fraction : integer;
    }

    function renderStats() {
      document.querySelectorAll('[data-stat-value]').forEach(function (el) {
        const value = Number(el.dataset.statValue);
        el.textContent = el.dataset.statKind === 'billed' ? billedMoney(value) : el.dataset.statKind === 'money' ? money(value) : el.dataset.statKind === 'duration' ? duration(value) : compact(value);
      });
    }

    function renderThemeOptions() {
      themeOptions.innerHTML = '';

      if (!filteredThemes.length) {
        const empty = document.createElement('div');
        empty.className = 'theme-empty';
        empty.textContent = 'No matching themes';
        themeOptions.appendChild(empty);
        themeSearch.removeAttribute('aria-activedescendant');

        return;
      }

      activeThemeIndex = Math.max(0, Math.min(activeThemeIndex, filteredThemes.length - 1));
      filteredThemes.forEach(function (option, index) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'theme-option-' + index;
        button.className = 'theme-option';
        button.setAttribute('role', 'option');
        button.setAttribute('aria-selected', option.id === themeChoice ? 'true' : 'false');
        button.dataset.active = index === activeThemeIndex ? 'true' : 'false';
        button.tabIndex = -1;
        const swatch = document.createElement('span');
        swatch.className = 'theme-swatch';
        swatch.style.background = 'linear-gradient(135deg, ' + option.theme.colors.bg + ' 0 50%, ' + option.theme.colors.accent + ' 50%)';
        const copy = document.createElement('span');
        copy.className = 'theme-option-copy';
        copy.textContent = option.id + (option.theme.name !== option.id ? ' · ' + option.theme.name : '');
        button.appendChild(swatch);
        button.appendChild(copy);
        button.addEventListener('mouseenter', function () {
          activeThemeIndex = index;
          themeOptions.querySelectorAll('.theme-option').forEach(function (item) { item.dataset.active = 'false'; });
          button.dataset.active = 'true';
          themeSearch.setAttribute('aria-activedescendant', button.id);
        });
        button.addEventListener('click', function () { selectTheme(option.id); });
        themeOptions.appendChild(button);
      });
      themeSearch.setAttribute('aria-activedescendant', 'theme-option-' + activeThemeIndex);
      const active = document.getElementById('theme-option-' + activeThemeIndex);
      if (active) active.scrollIntoView({ block: 'nearest' });
    }

    function filterThemeOptions() {
      const query = themeSearch.value.trim().toLowerCase();
      filteredThemes = dataset.availableThemes.filter(function (option) {
        return !query || option.id.toLowerCase().includes(query) || option.theme.name.toLowerCase().includes(query);
      });
      activeThemeIndex = Math.max(0, filteredThemes.findIndex(function (option) { return option.id === themeChoice; }));
      renderThemeOptions();
    }

    function openThemePicker() {
      themePickerPopover.hidden = false;
      themePickerButton.setAttribute('aria-expanded', 'true');
      themeSearch.setAttribute('aria-expanded', 'true');
      themeSearch.value = '';
      filteredThemes = dataset.availableThemes.slice();
      activeThemeIndex = Math.max(0, filteredThemes.findIndex(function (option) { return option.id === themeChoice; }));
      renderThemeOptions();
      themeSearch.focus();
    }

    function closeThemePicker(restoreFocus) {
      themePickerPopover.hidden = true;
      themePickerButton.setAttribute('aria-expanded', 'false');
      themeSearch.setAttribute('aria-expanded', 'false');
      themeSearch.removeAttribute('aria-activedescendant');
      if (restoreFocus) themePickerButton.focus();
    }

    function moveThemeSelection(delta) {
      if (!filteredThemes.length) return;
      activeThemeIndex = (activeThemeIndex + delta + filteredThemes.length) % filteredThemes.length;
      renderThemeOptions();
    }

    function selectTheme(id) {
      if (!setTheme(id)) return;
      closeThemePicker(true);
      render();
    }

    function setTheme(id) {
      const option = dataset.availableThemes.find(function (candidate) { return candidate.id === id; });
      if (!option) return false;
      themeChoice = option.id;
      themePickerLabel.textContent = option.id;
      if (themeNoteValue) themeNoteValue.textContent = option.id + ' from ' + option.theme.source;
      theme = option.theme;
      const root = document.documentElement;
      const colors = theme.colors;
      root.style.colorScheme = themeColorScheme(colors.bg);
      root.style.setProperty('--bg', colors.bg);
      root.style.setProperty('--panel', colors.panel);
      root.style.setProperty('--panel2', colors.panel2);
      root.style.setProperty('--line', colors.line);
      root.style.setProperty('--text', colors.text);
      root.style.setProperty('--muted', colors.muted);
      root.style.setProperty('--accent', colors.accent);
      root.style.setProperty('--accent2', colors.accent2);
      root.style.setProperty('--warning', colors.warning);
      colors.cells.forEach(function (color, index) { root.style.setProperty('--cell' + index, color); });
      root.style.setProperty('--font-ui', theme.fonts.ui);
      root.style.setProperty('--font-code', theme.fonts.code);
      return true;
    }

    ${enabled("plan-balance") ? planBalanceRuntimeSource() : ""}
    ${themeColorScheme.toString()}
    function escapeText(value) {
      return String(value).replace(/[&<>\"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; });
    }

    function formatDisplayDate(value) {
      if (!value) return '';
      const parts = value.split('-');
      return parts.length === 3 ? parts[2] + '/' + parts[1] + '/' + parts[0] : '';
    }

    function clearDateErrors() {
      [fromPickerEl, toPickerEl].forEach(function (el) {
        el.setCustomValidity('');
        el.removeAttribute('aria-invalid');
      });
      fromDateButton.removeAttribute('aria-invalid');
      toDateButton.removeAttribute('aria-invalid');
    }

    function updateDateDisplays() {
      fromPickerEl.value = fromDateValue;
      toPickerEl.value = toDateValue;
      fromDateDisplay.textContent = formatDisplayDate(fromDateValue) || 'Start';
      toDateDisplay.textContent = formatDisplayDate(toDateValue) || 'End';
    }

    function setCustomRange(from, to) {
      fromDateValue = from;
      toDateValue = to;
      updateDateDisplays();
      const custom = rangePresetEl.querySelector('option[value="custom"]');
      if (custom) custom.hidden = false;
      rangePresetEl.value = 'custom';
    }

    function commitDateValue(kind, value, source) {
      const nextFrom = kind === 'from' ? value : fromDateValue;
      const nextTo = kind === 'to' ? value : toDateValue;
      clearDateErrors();

      if (nextFrom && nextTo && nextFrom > nextTo) {
        source.setCustomValidity('Start date must be on or before end date');
        source.setAttribute('aria-invalid', 'true');
        (kind === 'from' ? fromDateButton : toDateButton).setAttribute('aria-invalid', 'true');
        source.reportValidity();
        return false;
      }

      setCustomRange(nextFrom, nextTo);
      render();
      return true;
    }

    function setPresetRange(preset) {
      const availableDates = preset === 'all' || !reportDates.length ? reportDates.concat(observedDates) : reportDates;
      const range = rangeForPreset(availableDates, preset, paymentEntryMonths);
      clearDateErrors();
      fromDateValue = range.from;
      toDateValue = range.to;
      updateDateDisplays();
    }

    function openCalendar(picker) {
      try {
        if (typeof picker.showPicker === 'function') {
          picker.showPicker();
          return;
        }
      } catch {}
      picker.focus();
      picker.click();
    }

    function filteredDaily(source = dataset.daily) {
      return source.filter(function (day) { return (!fromDateValue || day.date >= fromDateValue) && (!toDateValue || day.date <= toDateValue); });
    }

    function values() {
      const daily = filteredDaily();
      let cumulative = 0;

      if (modeEl.value === 'weekly') {
        const byWeek = new Map();

        for (let i = 0; i < daily.length; i += 7) {
          const chunk = daily.slice(i, i + 7);
          const total = chunk.reduce(function (sum, day) { return sum + day.totalTokens; }, 0);

          for (const day of chunk) {
            byWeek.set(day.date, total);
          }
        }

        return daily.map(function (day) { return Object.assign({ }, day, { displayValue: byWeek.get(day.date) || 0 }); });
      }

      return daily.map(function (day) {
        cumulative += day.totalTokens;
        return Object.assign({ }, day, { displayValue: modeEl.value === 'cumulative' ? cumulative : day.totalTokens });
      });
    }

    function tipFor(day) {
      const platform = day.platform?.breakdown.totalTokens;
      const source = platform ? '\\nAPI Platform : ' + compact(platform) : '';
      const billed = day.platform?.billedCostUsd;
      const cost = billed === undefined ? '\\nCodex estimate : ' + money(day.estimatedCostUsd) : '\\nCombined cost : ' + billedMoney(day.estimatedCostUsd) + '\\nCodex estimate : ' + money(day.estimatedCostUsd - billed) + '\\nPlatform billed : ' + billedMoney(billed);
      return day.date + '\\nTotal : ' + compact(day.displayValue) + ' tokens\\nLocal : ' + compact(day.localTokens.totalTokens) + '\\nBackend-only : ' + compact(day.unattributedTokens) + source + cost;
    }

    function renderHeatmap() {
      const days = values();
      const max = Math.max(1, ...days.map(function (day) { return day.displayValue; }));
      heatmap.innerHTML = '';

      for (const day of days) {
        const level = day.displayValue <= 0 ? 0 : Math.min(5, Math.max(1, Math.ceil(day.displayValue / max * 5)));
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.dataset.level = String(level);
        cell.dataset.tip = tipFor(day);
        cell.addEventListener('mousemove', showTip);
        cell.addEventListener('mouseleave', hideTip);
        heatmap.appendChild(cell);
      }
    }

    function smoothPath(points) {
      if (!points.length) return { line: '', commands: '' };
      let commands = '';
      for (let index = 0; index < points.length - 1; index += 1) {
        const previous = points[index - 1] || points[index];
        const current = points[index];
        const next = points[index + 1];
        const following = points[index + 2] || next;
        if (Math.abs(next.y - current.y) <= 0.5) {
          commands += ' L ' + next.x + ' ' + next.y;
          continue;
        }
        const control1X = current.x + (next.x - previous.x) / 6;
        const control1Y = current.y + (next.y - previous.y) / 6;
        const control2X = next.x - (following.x - current.x) / 6;
        const control2Y = next.y - (following.y - current.y) / 6;
        commands += ' C ' + control1X.toFixed(3) + ' ' + control1Y.toFixed(3) + ' ' + control2X.toFixed(3) + ' ' + control2Y.toFixed(3) + ' ' + next.x + ' ' + next.y;
      }
      return { line: 'M ' + points[0].x + ' ' + points[0].y + commands, commands: commands };
    }

    function selectedChartStyle() {
      return chartStyleEl.value === 'auto' ? (modeEl.value === 'daily' ? 'bar' : 'area') : chartStyleEl.value;
    }

    function renderChart() {
      const mode = modeEl.value;
      const style = selectedChartStyle();
      const trend = buildUsageTrend(filteredDaily(), mode);
      const overlap = document.getElementById('platformOverlap');
      if (overlap) {
        const count = dataset.platformWithheld.filter(analyticsDateMatches).length;
        overlap.hidden = count === 0;
        overlap.textContent = 'Possible Codex API-key overlap on ' + exact(count) + (count === 1 ? ' day' : ' days') + ', those Platform totals appear in the API Platform section';
      }
      chart.setAttribute('viewBox', '0 0 ' + USAGE_TREND_SIZE.width + ' ' + USAGE_TREND_SIZE.height);
      chart.innerHTML = renderUsageTrend(trend, mode, style, theme, { tokens: compact, money: money, billedMoney: billedMoney, escape: escapeText }, true);
      bindChartTips(chart);
    }

    function renderRoi() {
      const hasPaymentEvidence = (dataset.payments.sources || []).length > 0 || paymentDates.length > 0;
      const partial = !dataset.payments.complete || Boolean(dataset.payments.error);
      roiPartial.hidden = !hasPaymentEvidence || !partial;

      if (!hasPaymentEvidence) {
        roiUnavailable.textContent = 'Payment history unavailable, provide --payments-json or generate with live payment API access';
        roiUnavailable.hidden = false;
        roiContent.hidden = true;
        roiChart.innerHTML = '';
        return;
      }
      if (!fromDateValue || !toDateValue) {
        roiUnavailable.textContent = 'No usage dates are available for the ROI range';
        roiUnavailable.hidden = false;
        roiContent.hidden = true;
        roiChart.innerHTML = '';
        return;
      }

      roiUnavailable.hidden = true;
      roiContent.hidden = false;
      const daily = dataset.roiDaily || dataset.daily;
      const metrics = buildRoiMetrics(daily, paymentsByDate, fromDateValue, toDateValue);
      roiPaid.textContent = money(metrics.amountPaid);
      roiValue.textContent = money(metrics.estimatedApiValue);
      roiCoverage.textContent = metrics.valueCoveragePercent == null ? 'N/A' : percent(metrics.valueCoveragePercent);
      roiPercent.textContent = signedPercent(metrics.conventionalRoiPercent);
      roiCoverage.style.color = metrics.color;
      roiPercent.style.color = metrics.color;
      roiStatus.style.color = metrics.color;
      roiStatusDot.style.background = metrics.color;
      roiStatusText.textContent = metrics.status === 'positive' ? 'API-equivalent value exceeds spend' : metrics.status === 'negative' ? 'Spend exceeds API-equivalent value' : 'Spend and API-equivalent value are equal after cent rounding';
      const chartFrom = fromDateValue.slice(0, 7) + '-01';
      const chartMetrics = chartFrom === fromDateValue ? metrics : buildRoiMetrics(daily, paymentsByDate, chartFrom, toDateValue);
      renderRoiChart(chartMetrics.monthly, chartFrom);
    }

    function renderRoiChart(months, chartFrom) {
      const monthsWithEvidence = new Set();
      dataset.daily.forEach(function (day) {
        if (day.date >= chartFrom && day.date <= toDateValue) monthsWithEvidence.add(day.date.slice(0, 7));
      });
      paymentDates.forEach(function (date) {
        if (date >= chartFrom && date <= toDateValue) monthsWithEvidence.add(date.slice(0, 7));
      });
      const width = 920, height = 330, left = 78, right = 78, top = 30, bottom = 48;
      const chartW = width - left - right, chartH = height - top - bottom;
      const maximum = Math.max(1, ...months.flatMap(function (month) { return [month.amountPaid, month.estimatedApiValue]; }));
      const roiValues = months.map(function (month) { return month.conventionalRoiPercent; }).filter(function (value) { return value != null && Number.isFinite(value); });
      let roiMinimum = Math.min(0, ...roiValues);
      let roiMaximum = Math.max(0, ...roiValues);
      if (roiMinimum === roiMaximum) {
        roiMinimum -= 1;
        roiMaximum += 1;
      }
      roiChart.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      roiChart.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      roiChart.innerHTML = '';

      for (const fraction of [0, .25, .5, .75, 1]) {
        const y = top + chartH - fraction * chartH;
        const roiTick = roiMinimum + (roiMaximum - roiMinimum) * fraction;
        roiChart.insertAdjacentHTML('beforeend', '<line x1="'+left+'" x2="'+(width-right)+'" y1="'+y+'" y2="'+y+'" class="grid"/><text x="'+(left-10)+'" y="'+(y+4)+'" text-anchor="end" class="axis">'+escapeText(money(maximum*fraction))+'</text><text x="'+(width-right+10)+'" y="'+(y+4)+'" text-anchor="start" class="axis roi-percent-axis">'+escapeText(signedPercent(roiTick))+'</text>');
      }

      const pointsFor = function (key) {
        return months.map(function (month, index) {
          const x = months.length <= 1 ? left + chartW / 2 : left + index / (months.length - 1) * chartW;
          const y = top + chartH - month[key] / maximum * chartH;
          return { x: x, y: y, month: month };
        });
      };
      const spendPoints = pointsFor('amountPaid');
      const valuePoints = pointsFor('estimatedApiValue');
      const evidenceSegments = function (points) {
        const segments = [];
        let current = [];
        points.forEach(function (point) {
          if (!monthsWithEvidence.has(point.month.month)) {
            if (current.length) segments.push(current);
            current = [];
            return;
          }
          current.push(point);
        });
        if (current.length) segments.push(current);
        return segments;
      };
      const monthIndexes = new Map(months.map(function (month, index) { return [month.month, index]; }));
      const roiSegments = roiCurveSegments(months).flatMap(function (segment) {
        const points = segment.map(function (month) {
          const index = monthIndexes.get(month.month);
          const x = months.length <= 1 ? left + chartW / 2 : left + index / (months.length - 1) * chartW;
          const y = top + chartH - (month.conventionalRoiPercent - roiMinimum) / (roiMaximum - roiMinimum) * chartH;
          return { x: x, y: y, month: month };
        });
        return evidenceSegments(points);
      });
      roiSegments.forEach(function (segment) {
        roiChart.insertAdjacentHTML('beforeend', '<path class="roi-percent-line" aria-label="Conventional ROI curve" d="'+smoothPath(segment).line+'"/>');
      });
      evidenceSegments(spendPoints).forEach(function (segment) { roiChart.insertAdjacentHTML('beforeend', '<path class="roi-spend-line" d="'+smoothPath(segment).line+'"/>'); });
      evidenceSegments(valuePoints).forEach(function (segment) { roiChart.insertAdjacentHTML('beforeend', '<path class="roi-value-line" d="'+smoothPath(segment).line+'"/>'); });

      const monthLabelIndexes = new Set(sampleLabelIndexes(months.length, 8));
      months.forEach(function (month, index) {
        const spend = spendPoints[index];
        const value = valuePoints[index];
        if (!monthsWithEvidence.has(month.month)) {
          if (monthLabelIndexes.has(index)) {
            roiChart.insertAdjacentHTML('beforeend', '<text x="'+value.x+'" y="'+(height-17)+'" text-anchor="middle" class="axis">'+escapeText(month.month)+'</text>');
          }
          return;
        }
        const equalClass = month.status === 'break-even' ? ' roi-equal-dot' : '';
        const coverage = month.valueCoveragePercent == null ? 'N/A' : percent(month.valueCoveragePercent);
        const roi = signedPercent(month.conventionalRoiPercent);
        const tip = month.month + '\\nAmount paid : ' + money(month.amountPaid) + '\\nEstimated API value : ' + money(month.estimatedApiValue) + '\\nValue coverage : ' + coverage + '\\nConventional ROI : ' + roi;
        const roiY = month.conventionalRoiPercent == null ? null : top + chartH - (month.conventionalRoiPercent - roiMinimum) / (roiMaximum - roiMinimum) * chartH;
        const roiDot = roiY == null ? '' : '<circle class="roi-percent-dot" cx="'+value.x+'" cy="'+roiY+'" r="4"/>';
        const hitTarget = function (x, y) { return '<circle class="hit" cx="'+x+'" cy="'+y+'" r="13" data-tip="'+escapeText(tip)+'"/>'; };
        const roiHit = roiY == null ? '' : hitTarget(value.x, roiY);
        roiChart.insertAdjacentHTML('beforeend', roiDot+'<circle class="roi-spend-dot'+equalClass+'" cx="'+spend.x+'" cy="'+spend.y+'" r="4"/><circle class="roi-value-dot'+equalClass+'" cx="'+value.x+'" cy="'+value.y+'" r="4"/>'+roiHit+hitTarget(spend.x, spend.y)+hitTarget(value.x, value.y));
        if (monthLabelIndexes.has(index)) {
          roiChart.insertAdjacentHTML('beforeend', '<text x="'+value.x+'" y="'+(height-17)+'" text-anchor="middle" class="axis">'+escapeText(month.month)+'</text>');
        }
      });
      roiChart.querySelectorAll('[data-tip]').forEach(bindTip);
    }

    function emptyBreakdown() {
      return { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
    }

    function addTokenBreakdown(left, right) {
      return {
        totalTokens: (left.totalTokens || 0) + (right.totalTokens || 0),
        inputTokens: (left.inputTokens || 0) + (right.inputTokens || 0),
        cachedInputTokens: (left.cachedInputTokens || 0) + (right.cachedInputTokens || 0),
        outputTokens: (left.outputTokens || 0) + (right.outputTokens || 0),
        reasoningOutputTokens: (left.reasoningOutputTokens || 0) + (right.reasoningOutputTokens || 0)
      };
    }

    function mergeNamedLocalUsage(left, right, key) {
      const rows = new Map(left.map(function (row) { return [row[key], Object.assign({}, row, { breakdown: Object.assign({}, row.breakdown) })]; }));
      (right || []).forEach(function (row) {
        const current = rows.get(row[key]) || Object.assign({}, row, { breakdown: emptyBreakdown(), costUsd: 0, inferredTokens: 0 });
        current.breakdown = addTokenBreakdown(current.breakdown, row.breakdown);
        current.costUsd += row.costUsd || 0;
        if (key === 'serviceTier') current.inferredTokens += row.inferredTokens || 0;
        rows.set(row[key], current);
      });
      return [...rows.values()].sort(function (a, b) { return b.breakdown.totalTokens - a.breakdown.totalTokens; });
    }

    function filteredLocalModels() {
      const models = new Map();

      filteredDaily().forEach(function (day) {
        const fallbackCostDenominator = Math.max(1, day.localTokens.totalTokens || 0);
        const rows = Array.isArray(day.modelUsage) ? day.modelUsage : Object.entries(day.models || {}).map(function (entry) {
          return { model: entry[0], breakdown: entry[1], costUsd: (day.knownLocalCostUsd || 0) * entry[1].totalTokens / fallbackCostDenominator, reasoningEfforts: [], serviceTiers: [] };
        });
        rows.forEach(function (row) {
          const current = models.get(row.model) || { model: row.model, breakdown: emptyBreakdown(), costUsd: 0, reasoningEfforts: [], serviceTiers: [] };
          current.breakdown = addTokenBreakdown(current.breakdown, row.breakdown);
          current.costUsd += row.costUsd || 0;
          current.reasoningEfforts = mergeNamedLocalUsage(current.reasoningEfforts, row.reasoningEfforts, 'effort');
          current.serviceTiers = mergeNamedLocalUsage(current.serviceTiers, row.serviceTiers, 'serviceTier');
          models.set(row.model, current);
        });
      });

      return [...models.values()].sort(function (a, b) { return b.breakdown.totalTokens - a.breakdown.totalTokens; });
    }

    function capabilityDateMatches(date) {
      const value = String(date || '').slice(0, 10);
      return (!fromDateValue || value >= fromDateValue) && (!toDateValue || value <= toDateValue);
    }

    function filteredCapabilityRows() {
      const rows = new Map();

      ((dataset.local && dataset.local.capabilityEvents) || []).filter(function (event) {
        return capabilityDateMatches(event.date);
      }).forEach(function (event) {
        const key = event.kind + '\\u0000' + event.name;
        const current = rows.get(key) || { kind: event.kind, name: event.name, count: 0, evidenceCounts: {}, confidenceCounts: {}, events: [] };
        current.count += 1;
        current.evidenceCounts[event.evidenceType] = (current.evidenceCounts[event.evidenceType] || 0) + 1;
        current.confidenceCounts[event.confidence] = (current.confidenceCounts[event.confidence] || 0) + 1;
        current.events.push(event);
        rows.set(key, current);
      });

      return [...rows.values()].sort(function (a, b) {
        return b.count - a.count || latestCapabilityDate(b).localeCompare(latestCapabilityDate(a)) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind);
      });
    }

    function latestCapabilityDate(row) {
      return row.events.reduce(function (latest, event) {
        return event.date > latest ? event.date : latest;
      }, '');
    }

    function analyticsDateMatches(date) {
      const value = String(date || '').slice(0, 10);
      return (!fromDateValue || value >= fromDateValue) && (!toDateValue || value <= toDateValue);
    }

    function numeric(value) {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    }

    function labelClient(value) {
      const normalized = String(value || 'unknown').toLowerCase().replace(/^codex_/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const known = { cli: 'CLI', desktop_app: 'Desktop app', ide_vscode: 'VS Code', vscode: 'VS Code', service_exec: 'Service exec', exec: 'Service exec', github_code_review: 'GitHub code review', pr: 'PR', qa: 'QA' };
      if (known[normalized]) return known[normalized];
      return normalized.split('_').map(function (word) { return word ? word[0].toUpperCase() + word.slice(1) : ''; }).join(' ');
    }

    function aggregateFilteredModels(workspace, daily) {
      const models = new Map();
      workspace.forEach(function (bucket) {
        (bucket.models || []).forEach(function (row) {
          const model = String(row.model || 'unknown');
          const current = models.get(model) || { model: model, credits: 0, turns: 0, threads: 0, users: 0 };
          current.credits += numeric(row.credits);
          current.turns += numeric(row.turns);
          current.threads += numeric(row.threads);
          current.users = Math.max(current.users, numeric(row.users));
          models.set(model, current);
        });
      });
      daily.forEach(function (bucket) {
        (bucket.models || []).forEach(function (row) {
          const model = String(row.model || 'unknown');
          const current = models.get(model) || { model: model, credits: 0, turns: 0, threads: 0, users: 0 };
          current.credits += numeric(row.credits);
          models.set(model, current);
        });
      });
      return [...models.values()].sort(function (a, b) { return (b.turns || b.credits) - (a.turns || a.credits); }).slice(0, 12);
    }

    function aggregateFilteredVariants(daily) {
      const variants = new Map();
      daily.forEach(function (bucket) {
        (bucket.models || []).forEach(function (row) {
          const speed = row.speed || 'standard';
          const key = row.model + '\\u0000' + speed;
          const current = variants.get(key) || { model: row.model, speed: speed, credits: 0 };
          current.credits += numeric(row.credits);
          variants.set(key, current);
        });
      });
      return [...variants.values()].filter(function (row) { return row.credits > 0; }).sort(function (a, b) { return b.credits - a.credits; });
    }

    function aggregateFilteredSurfaces(daily, workspace) {
      const percentages = new Map();
      daily.forEach(function (bucket) {
        Object.entries(bucket.productSurfaceUsageValues || {}).forEach(function (entry) {
          const surface = labelClient(entry[0]);
          percentages.set(surface, (percentages.get(surface) || 0) + numeric(entry[1]));
        });
      });
      const stats = new Map();
      workspace.forEach(function (bucket) {
        (bucket.clients || []).forEach(function (client) {
          const surface = labelClient(client.client_id || client.clientId || client.source || 'unknown');
          const current = stats.get(surface) || { turns: 0, threads: 0, users: 0, credits: 0, textTotalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
          current.turns += numeric(client.turns);
          current.threads += numeric(client.threads);
          current.users = Math.max(current.users, numeric(client.users));
          current.credits += numeric(client.credits);
          current.inputTokens += numeric(client.uncached_text_input_tokens || client.uncachedTextInputTokens);
          current.cachedInputTokens += numeric(client.cached_text_input_tokens || client.cachedTextInputTokens);
          current.outputTokens += numeric(client.text_output_tokens || client.textOutputTokens);
          current.textTotalTokens += numeric(client.text_total_tokens || client.textTotalTokens);
          stats.set(surface, current);
        });
      });
      const totalPercent = Math.max(1, [...percentages.values()].reduce(function (sum, value) { return sum + value; }, 0));
      const surfaces = new Set([...percentages.keys()].concat([...stats.keys()]));
      return mergeSurfaceRows([...surfaces].map(function (surface) {
        const row = stats.get(surface) || {};
        return { surface: surface, credits: row.credits || 0, percent: (percentages.get(surface) || 0) / totalPercent * 100, turns: row.turns || 0, threads: row.threads || 0, users: row.users || 0, textTotalTokens: row.textTotalTokens || 0, inputTokens: row.inputTokens || 0, cachedInputTokens: row.cachedInputTokens || 0, outputTokens: row.outputTokens || 0 };
      })).filter(function (row) { return row.credits > 0 || row.percent > 0 || row.turns > 0 || row.textTotalTokens > 0; }).slice(0, 12);
    }

    function filteredAnalytics() {
      const analytics = dataset.analytics;
      if (!analytics) return null;
      const dailySource = analytics.dailyTokenUsageBreakdown && analytics.dailyTokenUsageBreakdown.data;
      const workspaceSource = analytics.workspaceUsageCounts && analytics.workspaceUsageCounts.data;
      if (!Array.isArray(dailySource) && !Array.isArray(workspaceSource)) return analytics;
      const daily = Array.isArray(dailySource) ? dailySource.filter(function (bucket) { return analyticsDateMatches(bucket.date); }) : [];
      const workspace = Array.isArray(workspaceSource) ? workspaceSource.filter(function (bucket) { return analyticsDateMatches(bucket.date); }) : [];
      return Object.assign({}, analytics, {
        byModel: aggregateFilteredModels(workspace, daily),
        byModelVariants: aggregateFilteredVariants(daily),
        bySurface: aggregateFilteredSurfaces(daily, workspace)
      });
    }

    function mergePlatformTokens(previous, next) {
      const current = previous || { breakdown: emptyBreakdown(), cacheRateInputTokens: 0, cachedInputTokensForRate: 0, reasoningMetricOutputTokens: 0, reasoningOutputTokensForRate: 0 };
      current.breakdown = addTokenBreakdown(current.breakdown, next.breakdown);
      current.cacheRateInputTokens += next.cacheRateInputTokens;
      current.cachedInputTokensForRate += next.cachedInputTokensForRate;
      current.reasoningMetricOutputTokens += next.reasoningMetricOutputTokens;
      current.reasoningOutputTokensForRate += next.reasoningOutputTokensForRate;
      return current;
    }

    function mergePlatformTiers(previous, rows) {
      const tiers = previous || new Map();
      for (const tier of rows) {
        const key = modeTier(tier.serviceTier);
        tiers.set(key, mergePlatformTokens(tiers.get(key), tier));
      }
      return tiers;
    }

    function filteredPlatformBreakdown() {
      const models = new Map();
      let total, billed;
      for (const day of filteredDaily()) {
        const platform = day.platform;
        if (!platform) continue;
        if (platform.billedCostUsd !== undefined) billed = (billed ?? 0) + platform.billedCostUsd;
        if (!platform.dimensions) continue;
        const { dimensions } = platform;
        total = mergePlatformTokens(total, platform);
        total.tiers = mergePlatformTiers(total.tiers, dimensions.serviceTiers);
        const rows = Object.entries(dimensions.models);
        if (dimensions.unreportedModel) rows.push([undefined, dimensions.unreportedModel]);
        for (const [model, contribution] of rows) {
          const current = mergePlatformTokens(models.get(model), contribution);
          current.tiers = mergePlatformTiers(current.tiers, contribution.serviceTiers);
          models.set(model, current);
        }
      }
      return { total, models, billed };
    }

    function filteredReportModels(analytics, platform) {
      const cloudRows = analytics && analytics.byModel ? analytics.byModel : [];
      const cloudByModel = new Map(cloudRows.map(function (row) { return [row.model, row]; }));
      const localRows = filteredLocalModels().map(function (usage) {
        const cloud = cloudByModel.get(usage.model);
        return { model: usage.model, credits: cloud ? cloud.credits : 0, turns: cloud ? cloud.turns : 0, threads: cloud ? cloud.threads : 0, users: cloud ? cloud.users : 0, localTokens: usage.breakdown.totalTokens, localBreakdown: usage.breakdown, localCostUsd: usage.costUsd, reasoningEfforts: usage.reasoningEfforts, serviceTiers: usage.serviceTiers, source: cloud ? 'local+cloud' : 'local' };
      });
      const localNames = new Set(localRows.map(function (row) { return row.model; }));
      const cloudOnlyRows = cloudRows.filter(function (row) { return !localNames.has(row.model); }).map(function (row) {
        return Object.assign({}, row, { localTokens: 0, localBreakdown: emptyBreakdown(), localCostUsd: 0, reasoningEfforts: [], serviceTiers: [], source: 'cloud' });
      });
      const byModel = new Map(localRows.concat(cloudOnlyRows).map((row) => [row.model, row]));
      for (const [model, contribution] of platform.models) {
        if (!contribution.breakdown.totalTokens) continue;
        const row = byModel.get(model) || { model: model || 'Unreported model', localTokens: 0, localBreakdown: emptyBreakdown(), localCostUsd: 0, reasoningEfforts: [], serviceTiers: [], source: 'platform', turns: 0, threads: 0, credits: 0 };
        row.platform = contribution;
        byModel.set(model, row);
      }
      return [...byModel.values()].sort((first, second) => modelTokens(second) - modelTokens(first));
    }

    function modelTokens(row) {
      return row.localTokens + (row.platform?.breakdown.totalTokens || 0);
    }

    function renderAnalytics() {
      const analytics = dataset.analytics;
      const filtered = filteredAnalytics();
      const platform = filteredPlatformBreakdown();
      const models = filteredReportModels(filtered, platform);
      const capabilities = filteredCapabilityRows();
      const surfaces = filteredSurfaceRows(filtered, platform);
      const range = fromDateValue + '/' + toDateValue;
      if (reportSections.has('turn-timing') && timingRange !== range) {
        const turns = auditFacts('turn').filter((fact) => (!fromDateValue || fact.date >= fromDateValue) && (!toDateValue || fact.date <= toDateValue));
        turnTiming = buildTurnTimingIndex(turns.map((turn) => ({ ...turn, serviceTier: modeTier(turn.serviceTier), cyberAccessProgram: turn.cyberAccessProgram || 'standard' })));
        timingRange = range;
      }

      if (models.length === 0 && capabilities.length === 0 && surfaces.length === 0 && filteredDaily().length === 0) {
        analyticsBreakdown.innerHTML = '<div class="model-section"><h3>Dashboard data unavailable</h3><p>' + escapeText(analytics && analytics.error ? analytics.error : 'No wham analytics response was available for this run') + '</p></div>';

        return;
      }

      const showModelPanel = ['models', 'skills', 'thinking', 'mode', 'cyber', 'token', 'input', 'output'].some(function (section) { return reportSections.has(section); });
      const modelHtml = showModelPanel ? modelPanel(models, filtered && filtered.byModelVariants ? filtered.byModelVariants : [], surfaces, platform.total) : '';
      const surfaceHtml = !showModelPanel && reportSections.has('surfaces') ? surfacePanel(surfaces) : '';
      analyticsBreakdown.innerHTML = modelHtml + surfaceHtml;
      analyticsBreakdown.querySelectorAll('[data-tip]').forEach(bindTip);
    }

    function estimatedVariantRows(row, variants) {
      const totalCredits = variants.reduce(function (sum, variant) { return sum + variant.credits; }, 0);
      const byTier = new Map();
      for (const variant of variants) {
        const speed = modeTier(variant.speed);
        const item = byTier.get(speed) || { speed, credits: 0 };
        item.credits += variant.credits;
        byTier.set(speed, item);
      }
      return [...byTier.values()].map(function (variant) {
        const share = totalCredits > 0 ? variant.credits / totalCredits : 0;
        return Object.assign({ }, variant, {
          label: serviceTierLabel(variant.speed),
          totalTokens: row.localTokens && share ? row.localTokens * share : 0,
          costUsd: row.localCostUsd && share ? row.localCostUsd * share : 0,
          source: row.localTokens && share ? 'cloud-estimate' : 'cloud-only',
          inferredTokens: 0,
          estimateSource: row.localTokens && share ? 'Estimated by allocating this model local total across WHAM speed credits' : 'WHAM exposes credits for this model version, but no local token count was available'
        });
      });
    }

    function modeTier(value) {
      const tier = turnTimingServiceTier(value);
      return ['unknown', 'unreported', 'incentivized-tier', 'data-sharing-incentive-tier'].includes(tier) ? 'default' : tier;
    }

    function serviceTierLabel(tier) {
      if (tier === 'default') {
        return 'Standard';
      }

      if (tier === 'priority') {
        return 'fast mode';
      }

      return String(tier || 'unknown').replace(/_/g, ' ');
    }

    function localServiceTierRows(row, variants) {
      let attributed;
      if (row.serviceTiers && row.serviceTiers.length) {
        const rows = new Map();
        for (const tier of row.serviceTiers) {
          const speed = modeTier(tier.serviceTier);
          const cloudVariant = (variants || []).find((variant) => modeTier(variant.speed) === speed);
          const item = rows.get(speed) || {
            label: serviceTierLabel(speed), speed,
            credits: cloudVariant ? cloudVariant.credits : 0,
            totalTokens: 0, breakdown: emptyBreakdown(), costUsd: 0, inferredTokens: 0, source: 'local'
          };
          item.totalTokens += tier.breakdown.totalTokens;
          item.breakdown = addTokenBreakdown(item.breakdown, tier.breakdown);
          item.costUsd += tier.costUsd;
          item.inferredTokens += tier.inferredTokens || 0;
          if (speed === 'default' && turnTimingServiceTier(tier.serviceTier) !== 'default') item.assumedStandard = true;
          rows.set(speed, item);
        }
        attributed = [...rows.values()];
      } else {
        attributed = estimatedVariantRows(row, variants || []).filter((variant) => variant.totalTokens > 0 || variant.credits > 0);
      }
      const remaining = row.localTokens - attributed.reduce((sum, tier) => sum + tier.totalTokens, 0);
      if (remaining > 0.000001) {
        const counts = attributed.reduce((sum, tier) => addTokenBreakdown(sum, tier.breakdown || emptyBreakdown()), emptyBreakdown());
        const breakdown = Object.fromEntries(Object.entries(row.localBreakdown).map(([field, count]) => [field, Math.max(0, count - counts[field])]));
        const costUsd = row.localCostUsd - attributed.reduce((sum, tier) => sum + tier.costUsd, 0);
        const standard = attributed.find((tier) => tier.speed === 'default');
        if (standard) {
          standard.totalTokens += remaining;
          standard.breakdown = addTokenBreakdown(standard.breakdown || emptyBreakdown(), breakdown);
          standard.costUsd += costUsd;
          standard.assumedStandard = true;
        } else attributed.push({ label: 'Standard', speed: 'default', credits: 0, totalTokens: remaining, breakdown, costUsd, assumedStandard: true, source: 'local' });
      }
      return attributed;
    }

    function modeRowsWithPlatform(rows, platformTiers) {
      for (const [speed, platform] of platformTiers || []) {
        if (!platform.breakdown.totalTokens) continue;
        const row = rows.find((item) => modeTier(item.speed) === speed);
        if (row) row.platform = platform;
        else rows.push({ label: serviceTierLabel(speed), speed, credits: 0, totalTokens: 0, costUsd: 0, platform });
      }
      const tokens = rows.some((row) => attributedTokens(row) > 0);
      if (!rows.some((row) => modeTier(row.speed) !== 'default' && (tokens ? attributedTokens(row) : row.credits) > 0)) return [];
      return rows.sort(function (a, b) { return (attributedTokens(b) || b.credits) - (attributedTokens(a) || a.credits); });
    }

    function serviceTierRows(row, variants) {
      return modeRowsWithPlatform(localServiceTierRows(row, variants), row.platform?.tiers);
    }

    function attributedTokens(row) {
      return row.totalTokens + (row.platform?.breakdown.totalTokens || 0);
    }

    function attributedValue(row) {
      const tokens = attributedTokens(row);
      if (!tokens) return compact(row.credits) + ' credits';
      return compact(tokens) + ' tokens' + (row.platform ? ' · ' + compact(row.platform.breakdown.totalTokens) + ' Platform' : '') + (row.totalTokens ? ' · ' + money(row.costUsd) + (row.platform ? ' Codex estimate' : '') : '');
    }

    function effortRows(row) {
      const local = (row.reasoningEfforts || []).map(function (effort) { return { ...effort, label: effort.effort, totalTokens: effort.breakdown.totalTokens }; });
      if (!local.some((effort) => effort.totalTokens > 0 && !['unknown', 'unreported'].includes(effort.label.toLowerCase()))) return [];
      if (row.platform) {
        const unreported = local.find((effort) => ['unknown', 'unreported'].includes(effort.label.toLowerCase()));
        if (unreported) Object.assign(unreported, { label: 'Unreported', platform: row.platform });
        else local.push({ label: 'Unreported', totalTokens: 0, platform: row.platform });
      }
      return local.sort(function (a, b) { return attributedTokens(b) - attributedTokens(a); });
    }

    function modelPanel(rows, variants, surfaces, platform) {
      const variantsByModel = modelVariantsByName(variants || []);
      const cyberByModel = cyberProgramUsage();
      const totalModelTokens = Math.max(1, rows.reduce(function (sum, row) { return sum + modelTokens(row); }, 0));
      const modelRows = reportSections.has('models') ? rows.map(function (row, index) {
        const color = modelColor(row.model);
        const total = modelTokens(row);
        const meter = total ? '<div class="meter" aria-label="'+escapeText(row.model)+' share of attributed tokens"><span style="width:'+meterWidth(total, totalModelTokens)+'; background:'+color+'"></span></div>' : '';
        const details = modelDetails(row, variantsByModel.get(row.model) || [], cyberRows(cyberByModel.get(row.model), row.platform, row.localTokens));
        return '<div class="model-group'+(index === rows.length - 1 ? ' last-model' : '')+'"><div class="row model-summary" data-tip="'+escapeText(modelTip(row))+'"><div class="row-label">'+escapeText(row.model)+'</div><div class="row-value">'+escapeText(modelValueText(row))+'</div>'+meter+'</div>'+details+'</div>';
      }).join('') : '';
      const overall = overallPanels(rows, variantsByModel, cyberByModel, platform);

      return '<div class="rows model-panel">' + (reportSections.has('models') ? '<div class="model-section"><h3>Models</h3>' + (rows.length ? '' : '<p>No usage was recorded in this date range</p>') + '</div>' : '') + modelRows + overall + (reportSections.has('surfaces') ? surfacePanel(surfaces) : '') + (reportSections.has('skills') ? capabilitySection() : '') + '</div>';
    }

    function modelValueText(row) {
      if (row.platform?.breakdown.totalTokens) {
        return compact(modelTokens(row)) + ' tokens · ' + compact(row.platform.breakdown.totalTokens) + ' Platform' + (row.localTokens ? ' · ' + money(row.localCostUsd) + ' Codex estimate' : '');
      }
      if (row.localTokens) {
        return compact(row.localTokens) + ' local tokens · ' + money(row.localCostUsd) + (row.source === 'local+cloud' && row.turns ? ' · ' + compact(row.turns) + ' cloud turns' : '');
      }

      return row.turns ? compact(row.turns) + ' cloud turns' : compact(row.credits) + ' cloud credits';
    }

    function modelTip(row) {
      const source = row.source === 'local+cloud' ? 'Local rollout usage + WHAM enrichment' : row.source === 'local' ? 'Local rollout usage' : row.source === 'platform' ? 'API Platform' : 'WHAM cloud only';
      let tip = row.model + '\\nSource : ' + source + (row.platform && row.source !== 'platform' ? ' + API Platform' : '');

      if (row.platform && row.localTokens) tip += '\\nCombined total : ' + compact(modelTokens(row)) + ' tokens\\n\\nCodex usage';

      if (row.localTokens) {
        tip += breakdownTip(row.localBreakdown) + '\\nEstimated local cost : ' + money(row.localCostUsd);
      }

      if (row.source !== 'local' && row.source !== 'platform') {
        tip += '\\nDashboard turns : ' + compact(row.turns) + '\\nThreads : ' + compact(row.threads) + '\\nCredits : ' + exact(row.credits, 2);
      }
      if (row.platform) tip += platformBreakdownTip(row.platform);
      return tip + timingTip(modelTurnTiming(row)?.total);
    }

    function modelTurnTiming(row) {
      return turnTiming?.byModel.get(row.model.toLowerCase());
    }

    function timingTip(timing) {
      if (!timing) return '';
      const { total, outcomes, firstToken, duration } = timing;
      const counted = Object.entries(outcomes).filter(([outcome, count]) => outcome !== 'unknown' || count).map(([outcome, count]) => exact(count) + ' ' + outcome).join(', ');
      return '\\n\\nLocal turns · ' + exact(total) + ' recorded\\n' + counted + '\\np50 / p90 (timed / recorded)\\nFirst token ' + auditTimingCell(firstToken, total) + ' · wall time ' + auditTimingCell(duration, total);
    }

    function platformBreakdownTip(platform) {
      if (!platform) return '';
      const { breakdown, cacheRateInputTokens: cacheInput, cachedInputTokensForRate: cacheHits, reasoningMetricOutputTokens: reasoningOutput, reasoningOutputTokensForRate: reasoningTokens } = platform;
      let tip = '\\n\\nAPI Platform\\nTotal tokens : ' + compact(breakdown.totalTokens) + '\\nInput : ' + compact(breakdown.inputTokens) + '\\nOutput : ' + compact(breakdown.outputTokens);
      if (cacheInput > 0) tip += '\\nCached input : ' + compact(cacheHits) + ' · ' + percent(cacheHits / cacheInput * 100) + ' hit rate on ' + compact(cacheInput) + ' measured input';
      else if (breakdown.inputTokens) tip += '\\nCache status unavailable';
      if (reasoningOutput > 0) tip += '\\nReasoning output : ' + compact(reasoningTokens) + ' · ' + percent(reasoningTokens / reasoningOutput * 100) + ' of ' + compact(reasoningOutput) + ' measured output';
      else if (breakdown.outputTokens) tip += '\\nReasoning detail unavailable';
      return tip;
    }

    function breakdownTip(breakdown) {
      if (!breakdown) {
        return '';
      }

      return '\\nTotal tokens : ' + compact(breakdown.totalTokens) + '\\nInput : ' + compact(breakdown.inputTokens) + '\\nCached input : ' + compact(breakdown.cachedInputTokens) + '\\nOutput : ' + compact(breakdown.outputTokens) + '\\nReasoning output : ' + compact(breakdown.reasoningOutputTokens);
    }

    function modelVariantsByName(variants) {
      const map = new Map();

      for (const variant of variants) {
        if (!map.has(variant.model)) {
          map.set(variant.model, []);
        }

        map.get(variant.model).push(variant);
      }

      for (const list of map.values()) {
        list.sort(function (a, b) { return b.credits - a.credits; });
      }

      return map;
    }

    function modelDetails(row, variants, programs) {
      const reasoning = reportSections.has('thinking') ? reasoningSection(row) : '';
      const tiers = reportSections.has('mode') ? serviceTierSection(row, variants) : '';
      const cyber = reportSections.has('cyber') ? cyberProgramSection(row, programs) : '';

      if (!reasoning && !tiers && !cyber) {
        return '';
      }

      return '<div class="model-details">' + reasoning + tiers + cyber + '</div>';
    }

    function cyberProgramUsage() {
      const byModel = new Map();
      (dataset.local.events || []).forEach(function (event) {
        if ((fromDateValue && event.date < fromDateValue) || (toDateValue && event.date > toDateValue)) return;
        const program = event.cyberAccessProgram === 'daybreak_blue' || event.cyberAccessProgram === 'daybreak_red' ? event.cyberAccessProgram : 'standard';
        const programs = byModel.get(event.model) || new Map();
        programs.set(program, (programs.get(program) || 0) + event.breakdown.totalTokens);
        byModel.set(event.model, programs);
      });
      return byModel;
    }

    function cyberRows(programs, platform, localTokens) {
      const entries = [...(programs || [])];
      if (!entries.some(function (entry) { return entry[0] !== 'standard' && entry[1] > 0; })) return [];
      const labels = { standard: 'Standard', daybreak_blue: 'Daybreak Blue', daybreak_red: 'Daybreak Red' };
      const rows = entries.map(function ([key, totalTokens]) { return { key, label: labels[key] || key, totalTokens }; });
      const unreported = Math.max(0, localTokens - entries.reduce((sum, [, tokens]) => sum + tokens, 0));
      if (platform?.breakdown.totalTokens || unreported) {
        const standard = rows.find((row) => row.key === 'standard');
        if (standard) Object.assign(standard, { totalTokens: standard.totalTokens + unreported, platform });
        else rows.push({ key: 'standard', label: labels.standard, totalTokens: unreported, platform });
      }
      return rows.sort(function (a, b) { return attributedTokens(b) - attributedTokens(a); });
    }

    function overallCyberUsage(rows, cyberByModel, platform) {
      const totals = new Map();
      for (const programs of cyberByModel.values()) {
        for (const [program, tokens] of programs) totals.set(program, (totals.get(program) || 0) + tokens);
      }
      return cyberRows(totals, platform, rows.reduce((sum, row) => sum + row.localTokens, 0));
    }

    function cyberProgramSection(model, programs) {
      if (!programs.length) return '';
      const total = programs.reduce(function (sum, program) { return sum + attributedTokens(program); }, 0) || 1;
      const title = model ? 'Cyber access program' : 'Overall cyber access program';
      const timings = model ? modelTurnTiming(model) : turnTiming?.overall;
      return '<div class="model-section"><h4>' + title + '</h4><div class="subrows">' + programs.map(function (program) {
        const tokens = attributedTokens(program);
        const share = tokens / total * 100;
        const source = program.platform ? 'Platform usage counts as Standard' : 'Local rollout turn context';
        const tip = (model?.model || title) + ' / ' + program.label + '\\nSource : ' + source + '\\nTokens : ' + compact(tokens) + '\\nShare : ' + percent(share) + platformBreakdownTip(program.platform) + timingTip(timings?.byCyberProgram.get(program.key));
        const value = compact(tokens) + ' tokens · ' + percent(share) + (program.platform ? ' · Platform' : '');
        return breakdownRow(program.label, value, tip, tokens, total, cyberProgramColor(program.key), Boolean(model));
      }).join('') + '</div></div>';
    }

    function reasoningSection(row) {
      const efforts = effortRows(row);

      if (!efforts.length) {
        return '';
      }

      return '<div class="model-section"><h4>Thinking effort</h4><div class="subrows">' + efforts.map(function (effort) {
        let source = effort.totalTokens ? 'Local rollout turn context' + breakdownTip(effort.breakdown) + '\\nCodex estimate : ' + money(effort.costUsd) : '';
        if (effort.platform) source += (source ? '\\n' : '') + 'API Platform does not report thinking effort';
        const tip = row.model + ' / ' + effort.label + '\\nSource : ' + source + platformBreakdownTip(effort.platform) + timingTip(modelTurnTiming(row)?.byEffort.get(effort.effort?.toLowerCase()));
        return breakdownRow(effort.label, attributedValue(effort), tip, attributedTokens(effort), modelTokens(row), reasoningColor(effort.label), true);
      }).join('') + '</div></div>';
    }

    function serviceTierSection(row, variants) {
      const tiers = serviceTierRows(row, variants);

      if (!tiers.length) {
        return '';
      }

      const denominator = modelTokens(row) || tiers.reduce(function (sum, tier) { return sum + tier.credits; }, 0) || 1;
      return '<div class="model-section"><h4>Mode mix</h4><div class="subrows">' + tiers.map(function (tier) {
        const value = attributedTokens(tier) || (modelTokens(row) ? 0 : tier.credits);
        let tip = row.model + ' / ' + tier.label;

        if (tier.source === 'local') {
          tip += '\\nSource : local rollout service tier' + breakdownTip(tier.breakdown) + '\\nEstimated cost : ' + money(tier.costUsd);
          if (tier.credits) tip += '\\nMatching WHAM credits : ' + exact(tier.credits, 2);

          if (tier.inferredTokens) {
            tip += '\\nInferred tier tokens : ' + compact(tier.inferredTokens) + '\\nEarlier same-model events were backfilled from the first subsequently recorded tier';
          }
        } else if (tier.source) {
          tip += '\\nSource : WHAM speed enrichment';
          if (tier.totalTokens) tip += '\\nEstimated tokens : ' + compact(tier.totalTokens) + '\\nEstimated cost : ' + money(tier.costUsd);
          tip += '\\nVariant credits : ' + exact(tier.credits, 2) + '\\n' + tier.estimateSource;
        }
        if (modeTier(tier.speed) === 'default' && (tier.platform || tier.assumedStandard)) tip += '\\nUsage with no reported mode and complimentary usage count as Standard';
        tip += platformBreakdownTip(tier.platform);
        if (tier.speed) tip += timingTip(modelTurnTiming(row)?.byServiceTier.get(modeTier(tier.speed)));
        return breakdownRow(tier.label, attributedValue(tier), tip, value, denominator, modeColor(tier.label), true);
      }).join('') + '</div></div>';
    }

    function breakdownRow(label, value, tip, tokens, total, color, nested) {
      return '<div class="' + (nested ? 'subrow' : 'row') + '" data-tip="' + escapeText(tip) + '"><div class="row-label">' + escapeText(label) + '</div><div class="row-value">' + escapeText(value) + '</div><div class="meter"><span style="width:' + meterWidth(tokens, total) + '; background:' + color + '"></span></div></div>';
    }

    function capabilitySection() {
      const rows = filteredCapabilityRows();

      if (!rows.length) {
        return '<div class="model-section capability-section"><h4>Skills &amp; plugins</h4><p>No high/medium-confidence usage evidence in this date range</p></div>';
      }

      const max = Math.max.apply(null, rows.map(function (row) { return row.count; }));
      return '<div class="model-section capability-section"><h4>Skills &amp; plugins</h4>' + rows.map(function (row) {
        const label = (row.kind === 'plugin' ? 'Plugin · ' : 'Skill · ') + row.name;
        const uses = row.count === 1 ? '1 use' : compact(row.count) + ' uses';
        return '<div class="row" data-tip="'+escapeText(capabilityTip(row))+'"><div class="row-label">'+escapeText(label)+'</div><div class="row-value">'+escapeText(uses)+'</div><div class="meter"><span style="width:'+meterWidth(row.count, max)+'; background:'+stableProgressColor(row.kind + ':' + row.name)+'"></span></div></div>';
      }).join('') + '</div>';
    }

    function capabilityTip(row) {
      const evidenceLabels = { injection: 'Injections', tool_call: 'Plugin tool calls', skill_file_read: 'SKILL.md reads' };
      let tip = (row.kind === 'plugin' ? 'Plugin · ' : 'Skill · ') + row.name + '\\nUses : ' + compact(row.count) + '\\nEvidence :';
      Object.keys(row.evidenceCounts).forEach(function (evidenceType) {
        tip += '\\n- ' + (evidenceLabels[evidenceType] || evidenceType) + ' : ' + compact(row.evidenceCounts[evidenceType]);
      });
      tip += '\\nConfidence : ' + compact(row.confidenceCounts.high || 0) + ' high';
      if (row.confidenceCounts.medium) tip += ', ' + compact(row.confidenceCounts.medium) + ' medium';

      return tip;
    }

    function overallUsageRows(rows, variantsByModel, platform) {
      const reasoning = new Map();
      const modes = new Map();

      rows.forEach(function (row) {
        (row.reasoningEfforts || []).forEach(function (effort) {
          const effortKey = effort.effort.toLowerCase();
          const key = effortKey === 'unreported' ? 'unknown' : effortKey;
          const item = reasoning.get(key) || { label: key === 'unknown' ? 'Unreported' : effort.effort, effortKey: key, totalTokens: 0, costUsd: 0 };
          item.totalTokens += effort.breakdown.totalTokens;
          item.costUsd += effort.costUsd;
          reasoning.set(key, item);
        });
        localServiceTierRows(row, variantsByModel.get(row.model) || []).forEach(function (tier) {
          if (!tier.totalTokens) return;
          const speed = modeTier(tier.speed);
          const item = modes.get(speed) || { label: serviceTierLabel(speed), speed, totalTokens: 0, costUsd: 0, estimated: false, assumedStandard: false };
          item.totalTokens += tier.totalTokens;
          item.costUsd += tier.costUsd;
          item.estimated = item.estimated || tier.source !== 'local';
          item.assumedStandard = item.assumedStandard || tier.assumedStandard;
          modes.set(speed, item);
        });
      });

      if (platform?.breakdown.totalTokens) {
        const unreported = reasoning.get('unknown');
        if (unreported) unreported.platform = platform;
        else reasoning.set('unknown', { label: 'Unreported', totalTokens: 0, platform });
      }
      const reasoningRows = [...reasoning.values()];
      reasoningRows.sort(function (a, b) { return attributedTokens(b) - attributedTokens(a); });
      const modeRows = modeRowsWithPlatform([...modes.values()], platform?.tiers);

      return { reasoningRows: reasoningRows, modeRows: modeRows };
    }

    function overallPanels(rows, variantsByModel, cyberByModel, platform) {
      const overall = overallUsageRows(rows, variantsByModel, platform);
      const reasoningRows = overall.reasoningRows;
      const modeRows = overall.modeRows;
      const overallCyberRows = overallCyberUsage(rows, cyberByModel, platform);
      const composition = summarizeTokenComposition(filteredDaily());
      const platformTokens = platform?.breakdown || emptyBreakdown();
      const measuredInput = platform?.cacheRateInputTokens || 0;
      const cachedInput = platform?.cachedInputTokensForRate || 0;
      const measuredOutput = platform?.reasoningMetricOutputTokens || 0;
      const reasoningOutput = platform?.reasoningOutputTokensForRate || 0;
      const platformDetail = function (tokens) { return platform ? 'API Platform : ' + compact(tokens) : ''; };
      const tokenRows = [
        { label: 'Input', tokens: composition.input, color: compositionColor('input'), detail: platformDetail(platformTokens.inputTokens) },
        { label: 'Output', tokens: composition.output, color: compositionColor('output'), detail: platformDetail(platformTokens.outputTokens) },
        { label: 'Unknown', tokens: composition.unknown, color: compositionColor('unknown'), detail: ['Backend-only : ' + compact(composition.backendOnly), 'Residual local total : ' + compact(composition.localResidual), platformDetail(Math.max(0, platformTokens.totalTokens - platformTokens.inputTokens - platformTokens.outputTokens))].filter(Boolean).join('\\n') }
      ];
      const inputWarning = composition.cacheCounterExcess ? '\\nCounter mismatch : cached input exceeds input by ' + compact(composition.cacheCounterExcess) + ' tokens, the displayed cached segment is clamped' : '';
      const inputRows = [
        { label: 'Cached input', tokens: composition.cachedInput, color: compositionColor('cached'), detail: platformDetail(cachedInput) },
        { label: 'Uncached input', tokens: composition.uncachedInput, color: compositionColor('uncached'), detail: platformDetail(Math.max(0, measuredInput - cachedInput)) },
        { label: 'Cache status unavailable', tokens: composition.unclassifiedInput || 0, color: compositionColor('unknown'), detail: platformDetail(composition.unclassifiedInput || 0) }
      ];
      const outputWarning = composition.reasoningCounterExcess ? '\\nCounter mismatch : reasoning output exceeds output by ' + compact(composition.reasoningCounterExcess) + ' tokens, the displayed reasoning segment is clamped' : '';
      const outputRows = [
        { label: 'Visible output', tokens: composition.visibleOutput, color: compositionColor('visible'), detail: platformDetail(Math.max(0, measuredOutput - reasoningOutput)) },
        { label: 'Reasoning output', tokens: composition.reasoningOutput, color: compositionColor('reasoning'), detail: platformDetail(reasoningOutput) },
        { label: 'Output detail unavailable', tokens: composition.unclassifiedOutput || 0, color: compositionColor('unknown'), detail: platformDetail(composition.unclassifiedOutput || 0) }
      ];

      const combined = composition.platformTokens !== undefined;
      const cacheRate = composition.cacheRate === undefined && composition.input > 0 ? composition.cachedInput / composition.input * 100 : composition.cacheRate;
      const cacheDetail = cacheRate == null ? '' : ' · ' + percent(cacheRate) + ' cache hit rate on measured input';
      return '<div class="overall-sections">' + (reportSections.has('thinking') ? overallSection('Overall thinking effort', reasoningRows, 'reasoning', 'Local totals across models') : '') + (reportSections.has('mode') ? overallSection('Overall mode mix', modeRows, 'mode', 'Local tiers with WHAM estimates where local tier data is missing') : '') + (reportSections.has('cyber') ? cyberProgramSection(null, overallCyberRows) : '') + (reportSections.has('token') ? compositionChart('Token composition', tokenRows, combined ? 'Recorded Codex and Platform input/output plus unclassified tokens' : 'Exact local input/output plus undistributed backend-only and residual local totals') : '') + (reportSections.has('input') ? compositionChart('Input details', inputRows, (combined ? 'Cached input across Codex and Platform' : 'Cached input is a subset of exact local input') + cacheDetail + inputWarning) : '') + (reportSections.has('output') ? compositionChart('Output details', outputRows, (combined ? 'Reasoning output where reported by Codex and Platform' : 'Reasoning output is a subset of exact local output') + outputWarning) : '') + '</div>';
    }

    function overallSection(titleText, rows, colorKind, sourceText) {
      if (!rows.length) {
        return '';
      }

      const total = rows.reduce(function (sum, row) { return sum + attributedTokens(row); }, 0) || 1;
      return '<div class="model-section"><h4>'+escapeText(titleText)+'</h4>' + rows.map(function (row) {
        const reasoning = colorKind === 'reasoning';
        const color = reasoning ? reasoningColor(row.label) : modeColor(row.label);
        const source = row.totalTokens ? sourceText : 'API Platform' + (reasoning ? ' does not report thinking effort' : row.speed ? ' service tier' : ' service tier unavailable');
        const local = row.totalTokens ? '\\nCodex tokens : ' + compact(row.totalTokens) + '\\nCodex estimate : ' + money(row.costUsd) : '';
        const timing = reasoning ? turnTiming?.overall.byEffort.get(row.effortKey) : turnTiming?.overall.byServiceTier.get(row.speed);
        const standard = !reasoning && row.speed === 'default' && (row.assumedStandard || row.platform) ? '\\nUsage with no reported mode and complimentary usage count as Standard' : '';
        const tip = titleText + ' / ' + row.label + '\\nSource : ' + source + local + (row.estimated ? '\\nContains WHAM-estimated mode allocation' : '') + standard + platformBreakdownTip(row.platform) + timingTip(timing);
        return breakdownRow(row.label, attributedValue(row), tip, attributedTokens(row), total, color, false);
      }).join('') + '</div>';
    }

    function compositionChart(titleText, rows, sourceText) {
      const total = rows.reduce(function (sum, row) { return sum + row.tokens; }, 0);
      const denominator = total || 1;
      const segments = rows.map(function (row) {
        const share = row.tokens / denominator * 100;
        const tip = titleText + ' / ' + row.label + '\\nSource : ' + sourceText + '\\nTokens : ' + compact(row.tokens) + '\\nShare : ' + percent(share) + (row.detail ? '\\n' + row.detail : '');
        return '<div class="composition-segment" role="img" aria-label="'+escapeText(row.label + ' ' + compact(row.tokens) + ' tokens')+'" data-tip="'+escapeText(tip)+'" style="flex-basis:'+share+'%; background:'+row.color+'"></div>';
      }).join('');
      const legend = rows.map(function (row) {
        const share = row.tokens / denominator * 100;
        const tip = titleText + ' / ' + row.label + '\\nSource : ' + sourceText + '\\nTokens : ' + compact(row.tokens) + '\\nShare : ' + percent(share) + (row.detail ? '\\n' + row.detail : '');
        return '<div class="composition-legend-row" data-tip="'+escapeText(tip)+'"><span class="composition-swatch" style="background:'+row.color+'"></span><span>'+escapeText(row.label)+'</span><span class="composition-value">'+escapeText(compact(row.tokens) + ' tokens · ' + percent(share))+'</span></div>';
      }).join('');
      return '<div class="model-section composition-section"><h4>'+escapeText(titleText)+'</h4><div class="composition-stack">'+segments+'</div><div class="composition-legend">'+legend+'</div></div>';
    }

    function filteredSurfaceRows(analytics, platform) {
      const rows = mergeSurfaceRows(analytics?.bySurface || []);
      const tokens = platform.total?.breakdown.totalTokens || 0;
      if (tokens || platform.billed !== undefined) {
        rows.push({ surface: 'API Platform', textTotalTokens: tokens, turns: 0, percent: 0, platform: true, usage: platform.total, billed: platform.billed });
        rows.sort(function (a, b) { return (b.textTotalTokens || b.turns || b.credits || b.percent) - (a.textTotalTokens || a.turns || a.credits || a.percent); });
      }
      return rows;
    }

    function surfacePanel(rows) {
      const totalSurfaceTokens = rows.reduce(function (sum, row) { return sum + row.textTotalTokens; }, 0);
      const codexSurfaceTokens = rows.reduce(function (sum, row) { return sum + (row.platform ? 0 : row.textTotalTokens); }, 0);
      const maxSurfaceTurns = rows.reduce(function (maximum, row) { return Math.max(maximum, row.turns); }, 0);

      return '<div class="model-section surface-section"><h3>Surfaces</h3><div class="rows">' + rows.map(function (row) {
        const color = surfaceColor(row.surface);
        if (row.platform) {
          const value = platformSurfaceValue(row);
          const tip = (row.usage ? platformBreakdownTip(row.usage).trimStart() : 'API Platform\\nToken totals unavailable') + (row.billed !== undefined ? '\\nOrganization billed (USD) : ' + billedMoney(row.billed) : '');
          return breakdownRow(row.surface, value, tip, row.textTotalTokens, totalSurfaceTokens, color, false);
        }
        const primaryText = row.textTotalTokens ? compact(row.textTotalTokens) + ' tokens' : percent(row.percent);
        const turnsText = compact(row.turns) + ' turns';
        const surfaceCost = codexSurfaceTokens ? dataset.summary.estimatedCostUsd * row.textTotalTokens / codexSurfaceTokens : 0;
        const mergedDetails = row.details.length > 1 ? '\\nMerged entries :\\n' + row.details.map(function (detail) { return detail.surface + ' : ' + (detail.textTotalTokens ? compact(detail.textTotalTokens) + ' tokens' : percent(detail.percent)) + ', ' + compact(detail.turns) + ' turns, ' + compact(detail.threads) + ' threads, ' + exact(detail.credits, 2) + ' credits'; }).join('\\n') : '';
        const tip = row.surface + '\\nTokens : ' + compact(row.textTotalTokens) + '\\nInput : ' + compact(row.inputTokens) + '\\nCached input : ' + compact(row.cachedInputTokens) + '\\nOutput : ' + compact(row.outputTokens) + '\\nTurns : ' + compact(row.turns) + '\\nThreads : ' + compact(row.threads) + '\\nCredits : ' + exact(row.credits, 2) + (row.textTotalTokens ? '\\nEstimated overall cost share : ' + money(surfaceCost) : '') + mergedDetails;
        const meterValue = row.textTotalTokens || row.percent || row.turns;
        const meterMaximum = row.textTotalTokens ? totalSurfaceTokens : row.percent ? 100 : maxSurfaceTurns;
        const meter = meterValue ? '<div class="meter"><span style="width:'+meterWidth(meterValue, meterMaximum)+'; background:'+color+'"></span></div>' : '';
        return '<div class="row surface-row" data-tip="'+escapeText(tip)+'"><div class="row-label">'+escapeText(row.surface)+'</div><div class="row-value surface-value"><span>'+escapeText(primaryText)+'</span><span>- '+escapeText(turnsText)+'</span></div>'+meter+'</div>';
      }).join('') + '</div></div>';
    }

    function platformSurfaceValue(row) {
      return [row.textTotalTokens ? compact(row.textTotalTokens) + ' tokens' : '', row.billed === undefined ? '' : billedMoney(row.billed) + ' billed'].filter(Boolean).join(' · ');
    }

    function bindTip(el) {
      el.addEventListener('mousemove', showTip);
      el.addEventListener('mouseleave', hideTip);
    }

    function showTip(event) {
      positionTip(event.currentTarget.dataset.tip, event.clientX, event.clientY);
    }

    function positionTip(text, x, y) {
      tooltip.textContent = text;
      tooltip.style.display = 'block';
      const bounds = tooltip.getBoundingClientRect();
      tooltip.style.left = Math.max(12, Math.min(window.innerWidth - bounds.width - 12, x + 14)) + 'px';
      tooltip.style.top = Math.max(12, Math.min(window.innerHeight - bounds.height - 12, y + 14)) + 'px';
    }

    function hideTip() {
      tooltip.style.display = 'none';
    }

    function bindChartTips(svg, onPoint) {
      const targets = [...svg.querySelectorAll('.hit')];
      targets.forEach(bindTip);
      const hits = onPoint ? targets.filter((hit) => hit.hasAttribute('data-bar-index')) : targets;
      let index = 0;
      function clearPoint() {
        delete svg.dataset.selectedIndex;
        hits[index]?.removeAttribute('data-keyboard-active');
        onPoint?.(null);
        chartKeyboardStatus.textContent = '';
        hideTip();
      }
      if (onPoint) {
        targets.forEach((hit) => hit.addEventListener('mouseenter', () => {
          if (!svg.hasAttribute('data-selected-index')) onPoint(hit);
        }));
        svg.onmouseleave = () => onPoint(svg.querySelector('[data-keyboard-active]'));
      }
      svg.setAttribute('tabindex', hits.length ? '0' : '-1');
      // Pointer focus runs before click, so start keyboard navigation at the pressed bar
      svg.onpointerdown = function (event) {
        if (event.button !== 0) return;
        const next = hits.indexOf(event.target);
        if (next < 0) {
          event.preventDefault();
          return;
        }
        if (document.activeElement !== svg) {
          hits[index]?.removeAttribute('data-keyboard-active');
          index = next;
        }
      };
      svg.onclick = function (event) {
        const next = hits.indexOf(event.target);
        if (next < 0 || (onPoint && svg.dataset.selectedIndex === hits[next].dataset.barIndex)) {
          clearPoint();
          return;
        }
        showPoint(next, true);
      };
      function showPoint(nextIndex, select = false) {
        hits[index]?.removeAttribute('data-keyboard-active');
        index = Math.max(0, Math.min(hits.length - 1, nextIndex));
        const hit = hits[index];
        if (!hit) return;
        if (select && onPoint) svg.dataset.selectedIndex = hit.dataset.barIndex;
        hit.setAttribute('data-keyboard-active', '');
        onPoint?.(hit);
        const bounds = hit.getBoundingClientRect();
        positionTip(hit.dataset.tip, bounds.x + bounds.width / 2, bounds.y);
        chartKeyboardStatus.textContent = hit.dataset.tip.replaceAll(String.fromCharCode(10), ', ');
      }
      svg.onfocus = function () { showPoint(index); };
      svg.onblur = function () {
        if (!svg.hasAttribute('data-selected-index')) clearPoint();
        chartKeyboardStatus.textContent = '';
        hideTip();
      };
      svg.onkeydown = function (event) {
        const offsets = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: hits.length - 1 };
        if (event.key === 'Escape') {
          clearPoint();
        } else if (onPoint && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          if (svg.hasAttribute('data-selected-index')) clearPoint();
          else showPoint(index, true);
        } else if (Object.hasOwn(offsets, event.key)) {
          event.preventDefault();
          showPoint(offsets[event.key], true);
        }
      };
    }

    function formatObservation(value, unit) {
      if (/^[A-Z]{3}$/.test(unit)) return exact(value, 6);
      if ((unit === 'requests' || unit === 'tokens' || unit === 'compactions') && Math.abs(value) >= 1000 && !rawCountsEl.checked) return compact(value);
      return exact(value, 2);
    }

    function observationMarkup(charts, empty) {
      const style = selectedChartStyle();
      for (const chart of charts) observationExports.set('observation-' + chart.name, { chart, style });
      return renderObservationCards(charts, theme, empty, style, chartDownloadMenu, formatObservation);
    }

    function renderObservations(container, charts, empty) {
      container.innerHTML = observationMarkup(charts, empty);
      container.querySelectorAll('svg[tabindex]').forEach((svg) => bindChartTips(svg));
    }

    function renderLocalAudits(kind) {
      if (!auditSections.includes(kind)) return;
      const localDownload = kind === 'activity' && document.getElementById('localIntensityDownload');
      if (localDownload) {
        localDownload.replaceChildren();
        auditChartExports.delete('observation-local-activity-heatmap');
      }
      const local = { ...dataset.local, events: dataset.auditEvents, auditFacts: kind === 'context' ? auditFacts('context').concat(auditFacts('compaction')) : kind === 'headroom' ? auditFacts('headroom') : [] };
      const content = renderLocalAuditSections({ timezone: dataset.timezone, local }, fromDateValue, toDateValue, theme, [kind], {
        externalDelegationSelector: true,
        downloadMenu: chartDownloadMenu,
        registerExport: function (target, svg) { auditChartExports.set(target, svg); },
        compactions: function (weeks) {
          const total = weeks.reduce(function (sum, point) { return sum + point.count; }, 0);
          const chart = {
            name: 'local-compactions',
            title: 'Weekly context compactions',
            unit: 'compactions',
            mode: 'weekly',
            description: 'Recorded compactions by week, weeks start Monday in the report time zone',
            points: weeks.map(function (point) { return { date: point.week, value: point.count, detail: 'Local rollout records' }; }),
            summary: exact(total) + ' recorded',
          };
          return observationMarkup([chart], '');
        },
        heatmap: function (heatmapData, timezone) {
          const target = 'observation-local-activity-heatmap';
          auditChartExports.set(target, function () { return renderLocalActivityHeatmapSvg(heatmapData, timezone, theme); });
          if (localDownload) localDownload.innerHTML = chartDownloadMenu(target, heatmapData.title);
          return '<div class="observation-chart">' + renderLocalActivityHeatmapSvg(heatmapData, timezone, theme, true) + '</div>';
        },
      }, modeEl.value);
      for (const [kind, markup] of Object.entries(content)) {
        const container = document.getElementById('audit-' + kind);
        if (!container) continue;
        container.innerHTML = markup;
        container.querySelectorAll('svg[tabindex]').forEach((svg) => bindChartTips(svg));
      }
    }

    function renderReportViews() {
      if (delegationView) document.querySelectorAll('[data-audit-delegation-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.auditDelegationPanel !== delegationView.value;
      });
      function show(id, visible) {
        const element = document.getElementById(id);
        if (element) element.hidden = !visible;
      }
      if (toolActivityView) {
        const tool = toolActivityView.value;
        document.querySelectorAll('[data-tool-panel], [data-tool-download]').forEach((item) => { item.hidden = (item.dataset.toolPanel || item.dataset.toolDownload) !== tool; });
        document.getElementById('toolActivityHint').textContent = tool === 'local' ? 'Hover recorded calls for outcomes and wait time by tool, dates use the report time zone' : 'Account activity by UTC day';
      }
      if (planView) {
        const choice = planView.value;
        const account = !['balance', 'context', 'headroom', 'credits'].includes(choice);
        show('planBalances', choice === 'balance');
        show('planWindowControl', choice === 'balance');
        show('accountLimits', account);
        show('audit-context', choice === 'context');
        show('audit-headroom', choice === 'headroom');
        show('creditObservations', choice === 'credits');
        const balanceHint = modeEl.value === 'weekly' ? 'Allowance remaining at the close of each UTC week or the latest available reading' :
          modeEl.value === 'cumulative' ? 'Allowance used since each estimated reset, stripes mark pending usage' :
          'Allowance remaining between readings and estimated resets, stripes mark pending usage';
        document.getElementById('planViewHint').textContent = choice === 'balance' ? balanceHint : account ? 'Percent of the full plan allowance reported by the account API' : choice === 'credits' ? 'Recorded balances and reconstructed Codex balances between readings' : '';
      }
      const activityHint = document.getElementById('activityConcentration');
      if (activityHint) {
        const local = (heatmapView?.value || (reportSections.has('intensity') ? 'daily' : 'local')) === 'local';
        show('dailyIntensity', !local);
        show('dailyIntensityDownload', !local);
        show('audit-activity', local);
        show('localIntensityDownload', local && auditChartExports.has('observation-local-activity-heatmap'));
        const activity = {
          daily: 'Recorded local tokens by weekday and hour in the report time zone',
          weekly: 'Recorded local tokens by hour for each selected week, weeks start Monday',
          cumulative: 'Running local tokens by hour from the first selected week',
        };
        activityHint.textContent = local ? activity[modeEl.value] : 'Hover a day to inspect total tokens, source breakdown and cost';
      }
    }

    function renderPlatform() {
      if (!platformView) return;
      const source = platformSources[Number(platformSource?.value || 0)];
      const container = document.getElementById('platformObservations');
      if (platformView.value !== 'platform-coverage') {
        const charts = platformSeries(source, fromDateValue, toDateValue, modeEl.value, platformView.value);
        renderObservations(container, charts, 'No Platform values for these dates');
        return;
      }
      const renderCoverage = (interactive) => renderPlatformCoverageSvg(source, fromDateValue, toDateValue, theme, interactive);
      const svg = renderCoverage(true);
      if (!svg) {
        container.innerHTML = '<p class="section-copy">No Platform export coverage for these dates</p>';
        return;
      }
      const target = 'observation-platform-coverage';
      auditChartExports.set(target, () => renderCoverage(false));
      container.innerHTML = '<article class="observation-card"><div class="observation-head"><div class="section-title"><h3>Organization export coverage</h3><p class="section-copy">Covered UTC days by capability, hover for source, activity and availability</p></div>' + chartDownloadMenu(target, 'Organization export coverage') + '</div><div class="observation-chart">' + svg + '</div></article>';
      container.querySelectorAll('svg[tabindex]').forEach((svg) => bindChartTips(svg));
    }

    const renderQueue = new Map();
    let rendering = false;

    function queueChart(id, draw) {
      const card = document.getElementById(id)?.closest('.section');
      if (!card) return;
      card.setAttribute('data-chart-loading', '');
      card.setAttribute('aria-busy', 'true');
      renderQueue.set(card, draw);
      hideTip();
      if (!rendering) {
        rendering = true;
        afterReportPaint(renderNextChart);
      }
    }

    function renderNextChart() {
      const next = renderQueue.entries().next();
      if (next.done) {
        rendering = false;
        reportRoot.setAttribute('aria-busy', 'false');
        return;
      }
      const [card, draw] = next.value;
      renderQueue.delete(card);
      try {
        draw();
      } catch (error) {
        reportError('Could not update ' + card.querySelector('h2').textContent, error);
      } finally {
        card.removeAttribute('data-chart-loading');
        card.removeAttribute('aria-busy');
      }
      setTimeout(renderNextChart, 0);
    }

    function renderIntensityCard() {
      const local = (heatmapView?.value || (reportSections.has('intensity') ? 'daily' : 'local')) === 'local';
      if (local) renderLocalAudits('activity'); else renderHeatmap();
      renderReportViews();
    }

    function renderPlanBalances() {
      const container = document.getElementById('planBalances');
      const sources = planBalanceSources(dataset.analytics);
      const minutes = Number(planWindow?.value ?? sources[0]?.history.windowMinutes);
      const style = selectedChartStyle();
      container.innerHTML = sources.filter(({ history }) => history.windowMinutes === minutes).map((source) => {
        const series = samplePlanBalance(source.history, fromDateValue, toDateValue, modeEl.value);
        if (!series) return '<p class="section-copy">' + escapeText(source.title) + ' · No balance history for the selected dates</p>';
        const target = 'observation-' + source.name;
        auditChartExports.set(target, (element) => renderPlanBalanceSvg(source, series, theme, { style, selectedIndex: Number(element.dataset.selectedIndex) }));
        return '<article class="observation-card">' + chartDownloadMenu(target, source.title) + '<div class="observation-chart">' + renderPlanBalanceSvg(source, series, theme, { interactive: true, style, compact: compactPlan.matches }) + '</div></article>';
      }).join('') || '<p class="section-copy">No plan balance history was returned for this account, local plan headroom uses separate readings from session logs</p>';
      container.querySelectorAll('svg[tabindex]').forEach((svg) => {
        const value = svg.querySelector('[data-balance-value]');
        const caption = svg.querySelector('[data-balance-caption]');
        const summary = value.textContent;
        const detail = caption.textContent;
        bindChartTips(svg, (hit) => {
          value.textContent = hit?.dataset.value ?? summary;
          caption.textContent = hit?.dataset.caption ?? detail;
        });
      });
    }

    function renderPlanCard() {
      if (planView.value === 'balance') {
        renderPlanBalances();
      } else if (planView.value === 'credits') {
        renderObservations(document.getElementById('creditObservations'), creditSeries(dataset, fromDateValue, toDateValue, modeEl.value), 'No credit balance observations for these dates');
      } else if (['context', 'headroom'].includes(planView.value)) {
        renderLocalAudits(planView.value);
      } else {
        renderExtendedAnalytics.renderLimits();
      }
      renderReportViews();
    }

    const viewRenderers = [
      ['attributionDimension', renderExtendedAnalytics.renderAttribution],
      ['toolActivityView', function () { renderExtendedAnalytics.renderTools(toolActivityView.value); renderReportViews(); }],
      ['messagesDimension', renderExtendedAnalytics.renderMessages],
      ['delegationView', function () { renderLocalAudits('delegation'); renderReportViews(); }],
      ['limitDimension', renderPlanCard],
    ];

    function render() {
      renderStats();
      queueChart('activityConcentration', renderIntensityCard);
      queueChart('chart', renderChart);
      queueChart('speedObservations', function () {
        renderObservations(document.getElementById('speedObservations'), timingSeries(dataset.local.timingSamples || [], fromDateValue, toDateValue, modeEl.value, auditFacts('assistant-message-coverage')), 'No timed local records for these dates');
      });
      queueChart('roiChart', renderRoi);
      queueChart('platformView', renderPlatform);
      for (const [id, draw] of viewRenderers) queueChart(id, draw);
      queueChart('topChats', renderExtendedAnalytics.renderChats);
      queueChart('analyticsBreakdown', renderAnalytics);
    }

    function heatmapCss() {
      return 'text{font-family:'+theme.fonts.ui+';fill:'+theme.colors.muted+'}.label{font-size:11px}.cell{stroke:'+theme.colors.bg+';stroke-width:2}svg{background:'+theme.colors.bg+'}';
    }

    function serializedChartSvg() {
      const mode = modeEl.value;
      const clone = chart.cloneNode(false);
      clone.innerHTML = renderUsageTrend(buildUsageTrend(filteredDaily(), mode), mode, selectedChartStyle(), theme, { tokens: compact, money: money, escape: escapeText });
      clone.removeAttribute('aria-describedby');
      clone.removeAttribute('aria-label');
      clone.removeAttribute('tabindex');
      clone.setAttribute('role', 'img');
      clone.setAttribute('width', USAGE_TREND_SIZE.width);
      clone.setAttribute('height', USAGE_TREND_SIZE.height);

      return '<?xml version="1.0" encoding="UTF-8"?>\\n' + new XMLSerializer().serializeToString(clone);
    }

    function serializedRoiSvg() {
      const clone = roiChart.cloneNode(true);
      clone.querySelectorAll('.hit').forEach(function (el) { el.remove(); });
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', '920');
      clone.setAttribute('height', '360');
      clone.setAttribute('viewBox', '0 0 920 360');
      const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      style.textContent = '.grid{stroke:'+theme.colors.line+'}.axis{fill:'+theme.colors.muted+';font-size:11px}.roi-percent-axis{fill:#f1fa8c}.roi-spend-line{fill:none;stroke:#ff5555;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.roi-value-line{fill:none;stroke:#50fa7b;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.roi-percent-line{fill:none;stroke:#f1fa8c;stroke-opacity:.55;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.roi-spend-dot{fill:#ff5555}.roi-value-dot{fill:#50fa7b}.roi-percent-dot{fill:#f1fa8c;fill-opacity:.55}.roi-equal-dot{fill:#f1fa8c}.roi-export-legend{fill:'+theme.colors.muted+';font-size:12px}text{font-family:'+theme.fonts.ui+'}svg{background:'+theme.colors.bg+'}';
      clone.insertBefore(style, clone.firstChild);
      clone.insertAdjacentHTML('beforeend', '<g><line x1="78" x2="96" y1="343" y2="343" stroke="#ff5555" stroke-width="3" stroke-linecap="round"/><text class="roi-export-legend" x="103" y="348">Amount paid</text><line x1="250" x2="268" y1="343" y2="343" stroke="#50fa7b" stroke-width="3" stroke-linecap="round"/><text class="roi-export-legend" x="275" y="348">Estimated API value</text><line x1="470" x2="488" y1="343" y2="343" stroke="#f1fa8c" stroke-opacity=".55" stroke-width="3" stroke-linecap="round"/><text class="roi-export-legend" x="495" y="348">Conventional ROI</text></g>');
      return '<?xml version="1.0" encoding="UTF-8"?>\\n' + new XMLSerializer().serializeToString(clone);
    }

    function serializedHeatmapSvg() {
      const days = values();
      const cell = 14, gap = 4, left = 14, top = 18;
      const cols = Math.max(1, Math.ceil(days.length / 7));
      const width = Math.max(220, left + cols * (cell + gap) + 12);
      const legendY = top + 7 * cell + 6 * gap + 14;
      const height = legendY + 28;
      const max = Math.max(1, ...days.map(function (day) { return day.displayValue; }));
      let body = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'"><style>'+heatmapCss()+'</style>';
      days.forEach(function (day, index) {
        const col = Math.floor(index / 7);
        const row = index % 7;
        const level = day.displayValue <= 0 ? 0 : Math.min(5, Math.max(1, Math.ceil(day.displayValue / max * 5)));
        const color = theme.colors.cells[level];
        body += '<rect class="cell" x="'+(left + col * (cell + gap))+'" y="'+(top + row * (cell + gap))+'" width="'+cell+'" height="'+cell+'" rx="3" fill="'+color+'"><title>'+escapeText(tipFor(day))+'</title></rect>';
      });
      const legendWidth = theme.colors.cells.length * 18;
      const legendX = width - legendWidth - 42;
      body += '<text class="label" x="'+(legendX-8)+'" y="'+(legendY+12)+'" text-anchor="end">Less</text>';
      theme.colors.cells.forEach(function (color, index) { body += '<rect class="cell" x="'+(legendX+index*18)+'" y="'+legendY+'" width="14" height="14" rx="3" fill="'+color+'"/>'; });
      body += '<text class="label" x="'+(legendX+legendWidth+4)+'" y="'+(legendY+12)+'">More</text></svg>';

      return '<?xml version="1.0" encoding="UTF-8"?>\\n' + body;
    }

    function serializedDashboardSvg() {
      const clone = analyticsBreakdown.cloneNode(true);
      clone.querySelectorAll('[data-tip]').forEach(function (el) { el.removeAttribute('data-tip'); });
      const width = 1100;
      const height = Math.max(520, analyticsBreakdown.scrollHeight + 36);
      const html = '<div xmlns="http://www.w3.org/1999/xhtml" class="dashboard-export">' + clone.outerHTML + '</div>';
      const css = '<style>.dashboard-export{box-sizing:border-box;width:1100px;padding:18px;background:'+theme.colors.panel+';color:'+theme.colors.text+';font:14px/1.45 '+theme.fonts.ui+'}.breakdown-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:start}.rows,.model-group,.model-details,.model-section,.subrows,.overall-sections{display:grid}.rows{gap:10px;margin-top:12px}.model-group{gap:9px;padding-bottom:12px;border-bottom:1px solid '+theme.colors.line+'}.model-group.last-model{padding-bottom:0;border-bottom:0}.model-details{gap:9px;margin-left:12px;padding-left:11px;border-left:1px solid '+theme.colors.line+'}.model-section,.subrows{gap:7px}.model-section+.model-section{padding-top:9px;border-top:1px solid '+theme.colors.line+'}.capability-section{padding-top:12px;border-top:1px solid '+theme.colors.line+'}.overall-sections{gap:12px;padding-top:14px;border-top:1px solid '+theme.colors.line+'}.model-section h4{margin:0;color:'+theme.colors.muted+';font-size:11px;text-transform:uppercase}.row,.subrow{display:grid;grid-template-columns:minmax(100px,1fr) minmax(0,auto);gap:10px;align-items:center;min-width:0}.surface-row{grid-template-columns:minmax(88px,.8fr) minmax(0,1.2fr)}.row-label,.row-value,.composition-value{overflow-wrap:anywhere}.row-value{max-width:360px;text-align:right;font-variant-numeric:tabular-nums;white-space:normal}.surface-value{display:flex;min-width:0;flex-wrap:wrap;justify-content:flex-end;gap:0 .35em;line-height:1.35}.surface-value>span{white-space:nowrap}.meter{grid-column:1/-1;height:7px;border-radius:999px;background:'+theme.colors.panel2+';overflow:hidden}.meter span{display:block;height:100%;min-width:7px;border-radius:inherit}.subrow{color:'+theme.colors.muted+';font-size:12px}.subrow .meter{height:5px}.composition-stack{display:flex;width:100%;height:16px;overflow:hidden;border-radius:999px;background:'+theme.colors.panel2+'}.composition-segment{height:100%}.composition-legend{display:grid;gap:5px}.composition-legend-row{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(0,auto);gap:7px;align-items:center;color:'+theme.colors.muted+';font-size:12px}.composition-swatch{width:9px;height:9px;border-radius:2px}.composition-value{max-width:360px;color:'+theme.colors.text+';text-align:right}h3{margin:0;color:'+theme.colors.muted+';font-size:13px}</style>';

      return '<?xml version="1.0" encoding="UTF-8"?>\\n<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'">' + css.replace('</style>', '.surface-section{padding-top:14px;border-top:1px solid '+theme.colors.line+'}</style>') + '<foreignObject width="100%" height="100%">' + html + '</foreignObject></svg>';
    }

    function renderDashboardCanvas() {
      const analytics = filteredAnalytics() || { };
      const platform = filteredPlatformBreakdown();
      const models = filteredReportModels(analytics, platform);
      const capabilities = filteredCapabilityRows();
      const variants = analytics.byModelVariants || [];
      const surfaces = filteredSurfaceRows(analytics, platform);
      const variantsByModel = modelVariantsByName(variants);
      const overall = overallUsageRows(models, variantsByModel, platform.total);
      const cyberByModel = cyberProgramUsage();
      const overallCyberRows = overallCyberUsage(models, cyberByModel, platform.total);
      const composition = summarizeTokenComposition(filteredDaily());
      const modelLineCount = models.reduce(function (sum, row) {
        const groups = [effortRows(row), serviceTierRows(row, variantsByModel.get(row.model) || []), cyberRows(cyberByModel.get(row.model), row.platform, row.localTokens)];
        return sum + 1 + groups.reduce((lines, group) => lines + (group.length ? group.length + 1 : 0), 0);
      }, 0) + capabilities.length + surfaces.length + overall.reasoningRows.length + overall.modeRows.length + overallCyberRows.length + 18;
      const width = 1600;
      const margin = 28;
      const mainWidth = width - margin * 2;
      const layer = document.createElement('canvas');
      layer.width = width;
      layer.height = Math.max(1400, 300 + modelLineCount * 58);
      let ctx = layer.getContext('2d');

      function font(weight, size) { return weight + ' ' + size + 'px ' + theme.fonts.ui; }

      function text(value) { return value == null ? '' : String(value); }

      function wrapCanvasLines(value, maxWidth) {
        const words = text(value).split(/\\s+/).filter(Boolean);
        const lines = [];
        let current = '';

        words.forEach(function (word) {
          const candidate = current ? current + ' ' + word : word;
          if (ctx.measureText(candidate).width <= maxWidth) {
            current = candidate;
            return;
          }
          if (current) lines.push(current);
          current = '';
          let part = '';
          [...word].forEach(function (character) {
            if (part && ctx.measureText(part + character).width > maxWidth) {
              lines.push(part);
              part = character;
            } else {
              part += character;
            }
          });
          current = part;
        });
        if (current) lines.push(current);
        return lines.length ? lines : [''];
      }

      function roundRect(x, y, w, h, r, fill, stroke) {
        const radius = Math.max(0, Math.min(r, w / 2, h / 2));
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      function title(x, y, value) {
        ctx.font = font('700', 16);
        ctx.fillStyle = theme.colors.muted;
        ctx.fillText(value, x, y);
      }

      function section(x, y, value) {
        ctx.font = font('700', 12);
        ctx.fillStyle = theme.colors.muted;
        ctx.fillText(value.toUpperCase(), x, y);
      }

      function separator(x, y, w) {
        ctx.strokeStyle = theme.colors.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.stroke();
      }

      function drawMeterFill(x, y, width, height, color) {
        if (width <= 0) return;
        if (width <= height) {
          ctx.beginPath();
          ctx.arc(x + height / 2, y + height / 2, height / 2, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          return;
        }
        roundRect(x, y, width, height, height / 2, color, '');
      }

      function barRow(x, y, w, label, valueText, value, max, color, options) {
        const indent = options && options.indent ? options.indent : 0;
        const muted = options && options.muted;
        const small = options && options.small;
        const fontSize = small ? 12 : 13;
        const lineHeight = small ? 15 : 17;
        const meterHeight = small ? 5 : 7;
        const valueWidth = Math.min(380, Math.max(150, w * .44));
        const labelWidth = Math.max(100, w - indent - valueWidth - 20);
        ctx.font = font(muted ? '500' : '650', fontSize);
        const labelLines = wrapCanvasLines(label, labelWidth);
        const valueLines = wrapCanvasLines(valueText, valueWidth);
        const lineCount = Math.max(labelLines.length, valueLines.length);
        ctx.fillStyle = muted ? theme.colors.muted : theme.colors.text;
        labelLines.forEach(function (line, index) { ctx.fillText(line, x + indent, y + index * lineHeight); });
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.colors.text;
        valueLines.forEach(function (line, index) { ctx.fillText(line, x + w, y + index * lineHeight); });
        ctx.textAlign = 'left';
        const textHeight = lineCount * lineHeight;
        if (options && options.noMeter) return textHeight + 8;
        const barY = y + textHeight + 3;
        roundRect(x + indent, barY, w - indent, meterHeight, meterHeight / 2, theme.colors.panel2, '');
        const proportionalWidth = Math.min(w - indent, (w - indent) * value / Math.max(1, max));
        drawMeterFill(x + indent, barY, value > 0 ? proportionalWidth : 0, meterHeight, color);
        return textHeight + meterHeight + lineHeight + 3;
      }

      function taskText(x, y, w, label, value) {
        ctx.font = font('650', 13);
        ctx.fillStyle = theme.colors.text;
        const labelLines = wrapCanvasLines(label, w);
        labelLines.forEach(function (line, index) { ctx.fillText(line, x, y + index * 17); });
        ctx.font = font('500', 12);
        ctx.fillStyle = theme.colors.muted;
        const valueLines = wrapCanvasLines(value, w);
        const valueY = y + labelLines.length * 17 + 2;
        valueLines.forEach(function (line, index) { ctx.fillText(line, x, valueY + index * 16); });
        return labelLines.length * 17 + valueLines.length * 16 + 12;
      }

      const panelY = margin;
      const modelX = margin;
      let y = panelY + 34;
      title(modelX + 16, y, 'Models');
      y += 34;
      const totalModelTokens = Math.max(1, models.reduce(function (sum, row) { return sum + modelTokens(row); }, 0));
      models.forEach(function (row, modelIndex) {
        if (modelIndex > 0) {
          y += 8;
          separator(modelX + 16, y, mainWidth - 32);
          y += 22;
        }
        const color = modelColor(row.model);
        const value = modelTokens(row) || row.turns || row.credits;
        const valueText = modelValueText(row);
        y += barRow(modelX + 16, y, mainWidth - 32, row.model, valueText, value, totalModelTokens, color, { noMeter: !modelTokens(row) });
        const efforts = effortRows(row);

        if (efforts.length) {
          y -= 4;
          section(modelX + 34, y, 'Thinking effort');
          y += 22;
          efforts.forEach(function (effort) {
            y += barRow(modelX + 16, y, mainWidth - 32, effort.label, attributedValue(effort), attributedTokens(effort), modelTokens(row), reasoningColor(effort.label), { indent: 18, small: true, muted: true });
          });
        }

        const tiers = serviceTierRows(row, variantsByModel.get(row.model) || []);
        if (tiers.length) {
          y -= 4;
          section(modelX + 34, y, 'Mode mix');
          y += 22;
          const denominator = modelTokens(row) || tiers.reduce(function (sum, tier) { return sum + tier.credits; }, 0) || 1;
          tiers.forEach(function (tier) {
            const tierValue = attributedTokens(tier) || (modelTokens(row) ? 0 : tier.credits);
            y += barRow(modelX + 16, y, mainWidth - 32, tier.label, attributedValue(tier), tierValue, denominator, modeColor(tier.label), { indent: 18, small: true, muted: true });
          });
        }
        const programs = cyberRows(cyberByModel.get(row.model), row.platform, row.localTokens);
        if (programs.length) {
          y -= 4;
          section(modelX + 34, y, 'Cyber access program');
          y += 22;
          const total = programs.reduce(function (sum, program) { return sum + attributedTokens(program); }, 0) || 1;
          programs.forEach(function (program) {
            const tokens = attributedTokens(program);
            y += barRow(modelX + 16, y, mainWidth - 32, program.label, compact(tokens) + ' tokens · ' + percent(tokens / total * 100) + (program.platform ? ' · Platform' : ''), tokens, total, cyberProgramColor(program.key), { indent: 18, small: true, muted: true });
          });
        }
      });

      function drawOverallRows(titleText, rows, colorKind) {
        if (!rows.length) return;
        y += 8;
        separator(modelX + 16, y, mainWidth - 32);
        y += 18;
        section(modelX + 16, y, titleText);
        y += 22;
        const total = rows.reduce(function (sum, row) { return sum + attributedTokens(row); }, 0) || 1;
        rows.forEach(function (row) {
          const color = colorKind === 'reasoning' ? reasoningColor(row.label) : modeColor(row.label);
          y += barRow(modelX + 16, y, mainWidth - 32, row.label, attributedValue(row), attributedTokens(row), total, color, { small: true });
        });
      }

      drawOverallRows('Overall thinking effort', overall.reasoningRows, 'reasoning');
      drawOverallRows('Overall mode mix', overall.modeRows, 'mode');
      if (overallCyberRows.length) {
        y += 8;
        separator(modelX + 16, y, mainWidth - 32);
        y += 18;
        section(modelX + 16, y, 'Overall cyber access program');
        y += 22;
        const total = overallCyberRows.reduce(function (sum, row) { return sum + attributedTokens(row); }, 0) || 1;
        overallCyberRows.forEach(function (row) {
          const tokens = attributedTokens(row);
          y += barRow(modelX + 16, y, mainWidth - 32, row.label, compact(tokens) + ' tokens · ' + percent(tokens / total * 100) + (row.platform ? ' · Platform' : ''), tokens, total, cyberProgramColor(row.key), { small: true });
        });
      }

      function drawCompositionStack(titleText, rows) {
        y += 8;
        separator(modelX + 16, y, mainWidth - 32);
        y += 18;
        section(modelX + 16, y, titleText);
        y += 18;
        const total = rows.reduce(function (sum, row) { return sum + row.tokens; }, 0);
        const denominator = total || 1;
        const stackX = modelX + 16;
        const stackWidth = mainWidth - 32;
        ctx.save();
        roundRect(stackX, y, stackWidth, 14, 7, theme.colors.panel2, '');
        ctx.clip();
        let offset = 0;
        rows.forEach(function (row) {
          const width = stackWidth * row.tokens / denominator;
          if (width > 0) {
            ctx.fillStyle = row.color;
            ctx.fillRect(stackX + offset, y, width, 14);
          }
          offset += width;
        });
        ctx.restore();
        y += 30;
        rows.forEach(function (row) {
          ctx.fillStyle = row.color;
          ctx.fillRect(stackX, y - 8, 9, 9);
          ctx.font = font('500', 12);
          ctx.fillStyle = theme.colors.muted;
          ctx.fillText(row.label, stackX + 16, y);
          ctx.textAlign = 'right';
          ctx.fillStyle = theme.colors.text;
          ctx.fillText(compact(row.tokens) + ' tokens · ' + percent(row.tokens / denominator * 100), modelX + mainWidth - 16, y);
          ctx.textAlign = 'left';
          y += 20;
        });
      }

      drawCompositionStack('Token composition', [
        { label: 'Input', tokens: composition.input, color: compositionColor('input') },
        { label: 'Output', tokens: composition.output, color: compositionColor('output') },
        { label: 'Unknown', tokens: composition.unknown, color: compositionColor('unknown') }
      ]);
      drawCompositionStack('Input details', [
        { label: 'Cached input', tokens: composition.cachedInput, color: compositionColor('cached') },
        { label: 'Uncached input', tokens: composition.uncachedInput, color: compositionColor('uncached') },
        { label: 'Cache status unavailable', tokens: composition.unclassifiedInput || 0, color: compositionColor('unknown') }
      ]);
      drawCompositionStack('Output details', [
        { label: 'Visible output', tokens: composition.visibleOutput, color: compositionColor('visible') },
        { label: 'Reasoning output', tokens: composition.reasoningOutput, color: compositionColor('reasoning') },
        { label: 'Output detail unavailable', tokens: composition.unclassifiedOutput || 0, color: compositionColor('unknown') }
      ]);

      if (surfaces.length) {
        y += 8;
        separator(modelX + 16, y, mainWidth - 32);
        y += 18;
        section(modelX + 16, y, 'Surfaces');
        y += 22;
        const totalSurfaceTokens = surfaces.reduce(function (sum, row) { return sum + row.textTotalTokens; }, 0) || 1;
        surfaces.forEach(function (row) {
          const valueText = row.platform ? platformSurfaceValue(row) : (row.textTotalTokens ? compact(row.textTotalTokens) + ' tokens' : percent(row.percent)) + ' - ' + compact(row.turns) + ' turns';
          y += barRow(modelX + 16, y, mainWidth - 32, row.surface, valueText, row.textTotalTokens, totalSurfaceTokens, surfaceColor(row.surface), { noMeter: !row.textTotalTokens });
        });
      }

      if (capabilities.length) {
        y += 8;
        separator(modelX + 16, y, mainWidth - 32);
        y += 18;
        section(modelX + 16, y, 'Skills & plugins');
        y += 22;
        const maxCapabilityUses = Math.max.apply(null, capabilities.map(function (row) { return row.count; }));
        capabilities.forEach(function (row) {
          const label = (row.kind === 'plugin' ? 'Plugin · ' : 'Skill · ') + row.name;
          const valueText = row.count === 1 ? '1 use' : compact(row.count) + ' uses';
          y += barRow(modelX + 16, y, mainWidth - 32, label, valueText, row.count, maxCapabilityUses, stableProgressColor(row.kind + ':' + row.name), { small: true });
        });
      }

      const contentBottom = y + 20;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = contentBottom + margin;
      ctx = canvas.getContext('2d');
      ctx.fillStyle = theme.colors.panel;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(layer, 0, 0);
      return canvas;
    }

    function saveDashboardAsPng(name) {
      const canvas = renderDashboardCanvas();
      canvas.toBlob(function (blob) {
        if (blob) saveBlob(blob, name);
      }, 'image/png');
    }

    async function download(target, kind) {
      if (target.startsWith('observation-')) {
        const current = observationExports.get(target);
        const element = document.getElementById(target);
        if (!element) return;
        const base = target.slice('observation-'.length);
        let name = base === 'local-activity-heatmap' && modeEl.value !== 'daily' ? base + '-' + modeEl.value : base;
        if (platformSource && base.startsWith('platform-')) name = platformSourceArtifactName(base, Number(platformSource.value));
        const auditExport = auditChartExports.get(target);
        if (!current && !auditExport) return;
        const svg = current ? renderObservationSvg(current.chart, theme, current.style, false, formatObservation) : auditExport(element);
        if (kind === 'svg') saveBlob(new Blob([svg], {type:'image/svg+xml;charset=utf-8'}), name + '.svg');
        else await saveSvgAsPng(svg, name + '.png');
        return;
      }
      const analyticsTarget = ({ 'analytics-attribution': 'attributionHistory', 'analytics-plugin': 'pluginActivity', 'analytics-skill': 'skillActivity', 'analytics-local-tool': 'localToolActivity', 'analytics-messages': 'messagesHistory' })[target];
      if (analyticsTarget) {
        const exported = renderExtendedAnalytics.exportChartSvg(analyticsTarget);
        if (!exported) return;
        if (kind === 'svg') saveBlob(new Blob([exported.svg], {type:'image/svg+xml;charset=utf-8'}), exported.name + '.svg');
        else await saveSvgAsPng(exported.svg, exported.name + '.png');
        return;
      }
      const name = target === 'heatmap' ? 'codex-usage-heatmap' : target === 'dashboard' ? 'codex-usage-dashboard' : target === 'roi' ? 'codex-usage-roi' : 'codex-usage-chart';

      if (target === 'dashboard' && kind === 'png') {
        saveDashboardAsPng(name + '.png');

        return;
      }

      const svg = target === 'heatmap' ? serializedHeatmapSvg() : target === 'dashboard' ? serializedDashboardSvg() : target === 'roi' ? serializedRoiSvg() : serializedChartSvg();

      if (kind === 'svg') {
        saveBlob(new Blob([svg], {type:'image/svg+xml;charset=utf-8'}), name + '.svg');
      } else {
        await saveSvgAsPng(svg, name + '.png');
      }
    }

    async function saveSvgAsPng(svg, name) {
      const img = new Image();
      const url = URL.createObjectURL(new Blob([svg], {type:'image/svg+xml;charset=utf-8'}));
      img.onload = function () {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 920;
        canvas.height = img.naturalHeight || 330;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = theme.colors.bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(function (blob) {
          URL.revokeObjectURL(url);
          if (blob) saveBlob(blob, name);
        }, 'image/png');
      };
      img.onerror = function () { URL.revokeObjectURL(url); console.error('PNG export failed while loading serialized SVG'); };
      img.src = url;
    }

    function saveBlob(blob, name) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }

    function updatePlatformViews() {
      const previous = platformView.value;
      const options = platformViewsBySource[Number(platformSource.value)];
      platformView.replaceChildren(...options.map(({ name, label }) => new Option(label, name)));
      if (options.some(({ name }) => name === previous)) platformView.value = previous;
    }

    const cardViewControls = [['platformView', renderPlatform], ['heatmapView', renderIntensityCard], ['planWindow', renderPlanCard], ...viewRenderers];

    function applyUrlOptions() {
      const params = new URLSearchParams(window.location.search);
      function selectFromUrl(control) {
        if (!control) return false;
        const value = params.get(control.id);
        if (value === null || !Array.from(control.options).some((option) => option.value === value && !option.hidden && !option.disabled)) return false;
        control.value = value;
        return true;
      }

      setTheme(params.get('theme'));
      selectFromUrl(modeEl);
      selectFromUrl(chartStyleEl);
      if (selectFromUrl(platformSource)) updatePlatformViews();
      for (const [id] of cardViewControls) selectFromUrl(document.getElementById(id));

      const exactCounts = params.get('rawCounts');
      if (exactCounts === 'true' || exactCounts === '1') rawCountsEl.checked = true;
      if (exactCounts === 'false' || exactCounts === '0') rawCountsEl.checked = false;

      if (selectFromUrl(rangePresetEl)) setPresetRange(rangePresetEl.value);
      const from = params.get('from');
      const to = params.get('to');
      const validFrom = from !== null && (from === '' || isIsoDay(from));
      const validTo = to !== null && (to === '' || isIsoDay(to));
      if (!validFrom && !validTo) return;
      const nextFrom = validFrom ? from : fromDateValue;
      const nextTo = validTo ? to : toDateValue;
      if (nextFrom && nextTo && nextFrom > nextTo) return;
      setCustomRange(nextFrom, nextTo);
    }

    modeEl.addEventListener('change', render);
    compactPlan.addEventListener('change', () => {
      if (planView?.value === 'balance') queueChart('limitDimension', renderPlanCard);
    });
    for (const [id, draw] of cardViewControls) {
      document.getElementById(id)?.addEventListener('change', function () { queueChart(id, draw); });
    }
    platformSource?.addEventListener('change', function () {
      updatePlatformViews();
      queueChart('platformSource', renderPlatform);
    });
    chartStyleEl.addEventListener('change', render);
    rangePresetEl.addEventListener('change', function () {
      if (rangePresetEl.value === 'custom') return;
      setPresetRange(rangePresetEl.value);
      render();
    });
    fromDateButton.addEventListener('click', function () { openCalendar(fromPickerEl); });
    toDateButton.addEventListener('click', function () { openCalendar(toPickerEl); });
    for (const [kind, picker] of [['from', fromPickerEl], ['to', toPickerEl]]) {
      const commit = () => {
        if (picker.value !== (kind === 'from' ? fromDateValue : toDateValue) || picker.hasAttribute('aria-invalid')) commitDateValue(kind, picker.value, picker);
      };
      picker.addEventListener('input', commit);
      picker.addEventListener('change', commit);
    }
    rawCountsEl.addEventListener('change', render);
    themePickerButton.addEventListener('click', function () {
      if (themePickerPopover.hidden) openThemePicker(); else closeThemePicker(false);
    });
    themePickerButton.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
        event.preventDefault();
        openThemePicker();
      }
    });
    themeSearch.addEventListener('input', filterThemeOptions);
    themeSearch.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveThemeSelection(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveThemeSelection(-1);
      } else if (event.key === 'Enter' && filteredThemes[activeThemeIndex]) {
        event.preventDefault();
        selectTheme(filteredThemes[activeThemeIndex].id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeThemePicker(true);
      }
    });
    themePicker.addEventListener('focusout', function () {
      setTimeout(function () {
        if (!themePicker.contains(document.activeElement)) closeThemePicker(false);
      }, 0);
    });
    document.addEventListener('click', function (event) {
      const button = event.target?.closest?.('[data-download-target]');
      if (button) {
        if (button.closest('[data-chart-loading]')) return;
        download(button.dataset.downloadTarget, button.dataset.downloadKind);
        const menu = button.closest('details');
        if (menu) menu.open = false;
      }
      if (!themePicker.contains(event.target)) closeThemePicker(false);
      document.querySelectorAll('details.download-menu[open]').forEach(function (menu) {
        if (!menu.contains(event.target)) menu.open = false;
      });
    });
    const costStat = document.getElementById('combinedCostStat');
    if (costStat) {
      costStat.dataset.tip = 'Combined cost · all report dates\\nCodex estimate : ' + money(Number(costStat.dataset.codexEstimate)) + '\\nPlatform billed : ' + billedMoney(Number(costStat.dataset.platformBilled));
      bindTip(costStat);
      costStat.addEventListener('focus', function () {
        const bounds = costStat.getBoundingClientRect();
        positionTip(costStat.dataset.tip, bounds.left + bounds.width / 2, bounds.bottom);
      });
      costStat.addEventListener('blur', hideTip);
      costStat.addEventListener('keydown', function (event) { if (event.key === 'Escape') hideTip(); });
    }
    applyUrlOptions();
    render();
    }
    const reportRoot = document.getElementById('report');
    function reportError(message, error) {
      const status = document.getElementById('reportLoadingStatus');
      status.textContent = message;
      status.classList.remove('chart-screen-reader');
      console.error(error);
    }
    function afterReportPaint(draw) {
      let pending = true;
      const start = function () {
        if (!pending) return;
        pending = false;
        clearTimeout(timer);
        draw();
      };
      const timer = setTimeout(start, 150);
      requestAnimationFrame(function () { requestAnimationFrame(start); });
    }
    function startReport() {
      const status = document.getElementById('reportLoadingStatus');
      try {
        initializeReport();
        status.textContent = '';
      } catch (error) {
        reportError('Could not load report charts', error);
      } finally {
        reportRoot.removeAttribute('data-report-loading');
        if (!reportRoot.querySelector('[data-chart-loading]')) reportRoot.setAttribute('aria-busy', 'false');
      }
    }
    afterReportPaint(startReport);
  </script>
</body>
</html>`;
  return html.replace(
    /<section class="(?:stats|section(?: notes)?)" hidden>[\s\S]*?<\/section>\s*/g,
    "",
  );
}

export function formatGeneratedAt(timestamp: string, timezone: string): string {
  const date = new Date(timestamp);

  if (Number.isNaN(date.getTime())) {
    return timestamp;
  }

  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
      timeZoneName: "longOffset",
      hourCycle: "h23",
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const offset = (values.timeZoneName ?? timezone).replace(/^GMT/, "UTC");

    return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}.${values.fractionalSecond ?? "000"} ${offset}`;
  } catch {
    return timestamp;
  }
}

function dateRangeControl(from: string, to: string): string {
  const displayFrom = from ? from.split("-").reverse().join("/") : "Start";
  const displayTo = to ? to.split("-").reverse().join("/") : "End";
  return `<div class="date-range-control" role="group" aria-label="Selected date range"><button id="fromDateButton" class="date-boundary" type="button" aria-label="Choose start date"><span id="fromDateDisplay">${escapeHtml(displayFrom)}</span></button><span class="date-range-separator" aria-hidden="true">-</span><button id="toDateButton" class="date-boundary" type="button" aria-label="Choose end date"><span id="toDateDisplay">${escapeHtml(displayTo)}</span></button><input id="fromPicker" type="date" value="${escapeHtml(from)}" aria-label="Start date"><input id="toPicker" type="date" value="${escapeHtml(to)}" aria-label="End date"></div>`;
}

function dateEntryCoverage(
  reportDates: string[],
  paymentMonths: string[],
  platformDates: string[],
  balanceDates: string[],
): string {
  const rows: string[] = [];
  if (reportDates.length > 0) {
    rows.push(
      `Usage entries : ${displayIsoDay(reportDates[0])} - ${displayIsoDay(reportDates.at(-1)!)}`,
    );
  }
  if (balanceDates.length > 0)
    rows.push(`Plan readings : ${displayIsoDay(balanceDates[0])} - ${displayIsoDay(balanceDates.at(-1)!)}`);
  if (paymentMonths.length > 0) {
    rows.push(
      `Payment entries : ${escapeHtml(paymentMonths[0])} - ${escapeHtml(paymentMonths.at(-1)!)}`,
    );
  }
  if (platformDates.length > 0) {
    rows.push(
      `API Platform coverage : ${displayIsoDay(platformDates[0])} - ${displayIsoDay(platformDates.at(-1)!)} UTC`,
    );
  }
  return rows.length > 0 ? `<div class="date-entry-coverage">${rows.join(" · ")}</div>` : "";
}

function displayIsoDay(value: string): string {
  return escapeHtml(value.split("-").reverse().join("/"));
}

function cssVars(theme: UsageTheme): string {
  const cells = theme.colors.cells;
  return `:root {
      color-scheme: ${themeColorScheme(theme.colors.bg)};
      --bg: ${theme.colors.bg};
      --panel: ${theme.colors.panel};
      --panel2: ${theme.colors.panel2};
      --line: ${theme.colors.line};
      --text: ${theme.colors.text};
      --muted: ${theme.colors.muted};
      --accent: ${theme.colors.accent};
      --accent2: ${theme.colors.accent2};
      --warning: ${theme.colors.warning};
      --cell0: ${cells[0]};
      --cell1: ${cells[1]};
      --cell2: ${cells[2]};
      --cell3: ${cells[3]};
      --cell4: ${cells[4]};
      --cell5: ${cells[5]};
      --font-ui: ${theme.fonts.ui};
      --font-code: ${theme.fonts.code};
    }`;
}

function stat(
  label: string,
  value: number,
  kind: "number" | "money" | "duration" = "number",
): string {
  const display =
    kind === "money"
      ? money(value)
      : kind === "duration"
        ? formatDuration(value)
        : compactNumber(value);
  return `<div class="stat"><strong data-stat-value="${value}" data-stat-kind="${kind}">${escapeHtml(display)}</strong><span>${escapeHtml(label)}</span></div>`;
}

function costStat(codex: number, platform: number): string {
  const total = codex + platform;
  return `<div class="stat stat-cost" id="combinedCostStat" tabindex="0" aria-describedby="tooltip" data-codex-estimate="${codex}" data-platform-billed="${platform}"><strong data-stat-value="${total}" data-stat-kind="billed">${escapeHtml(money(total))}</strong><span>Combined cost (USD)</span></div>`;
}

function formatDuration(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "unavailable";
  }
  let remaining = Math.floor(value);
  const parts: string[] = [];
  for (const [label, seconds] of [
    ["d", 86_400],
    ["h", 3_600],
    ["min", 60],
    ["s", 1],
  ] as const) {
    if (parts.length >= 2) {
      break;
    }
    const amount = Math.floor(remaining / seconds);
    if (amount > 0) {
      parts.push(`${amount} ${label}`);
      remaining -= amount * seconds;
    }
  }
  return parts.join(" ") || "unavailable";
}

function sourceSummary(dataset: UsageDataset): string {
  if (dataset.sources.length === 0) {
    return "none recorded";
  }

  const sources = dataset.sources.map((source) => escapeHtml(source.label)).join(", ");
  const merge = dataset.local.merge;
  return `${dataset.sources.length} ${pluralize("source", dataset.sources.length)} : ${sources}, merge diagnostics : ${merge.duplicateEvents} duplicate ${pluralize("event", merge.duplicateEvents)}, ${merge.duplicateSources} duplicate ${pluralize("source", merge.duplicateSources)}, ${merge.legacyOverlaps} legacy ${pluralize("overlap", merge.legacyOverlaps)}`;
}

function coverageSummary(dataset: UsageDataset): string {
  const coverage = dataset.local.coverage;
  const missing =
    coverage.missingRoots.length > 0
      ? `, missing roots : ${coverage.missingRoots.map(escapeHtml).join(", ")}`
      : ", no missing roots";
  return `${escapeHtml(coverage.status)}, parsed ${coverage.parsedFiles}/${coverage.discoveredFiles} discovered files, ${coverage.failedFiles} failed ${pluralize("file", coverage.failedFiles)}, ${coverage.malformedLines} malformed ${pluralize("line", coverage.malformedLines)}${missing}`;
}

function attributionSummary(dataset: UsageDataset): string {
  const total = dataset.local.attribution.totalTokens;
  const metric = (name: string, values: { completeTokens: number; certainTokens: number }) =>
    `${name} ${percentage(values.completeTokens, total)} complete / ${percentage(values.certainTokens, total)} certain`;
  return [
    metric("model", dataset.local.attribution.model),
    metric("reasoning effort", dataset.local.attribution.reasoningEffort),
    metric("service tier", dataset.local.attribution.serviceTier),
  ].join(", ");
}

function percentage(value: number, total: number): string {
  return `${(total > 0 ? (value / total) * 100 : 0).toFixed(1)}%`;
}

function parseDiagnostics(dataset: UsageDataset): string {
  if (dataset.local.parseErrors.length === 0) {
    return "";
  }

  const rows = dataset.local.parseErrors
    .map((error) => {
      const location = `${error.path}${error.line === undefined ? "" : `:${error.line}`}`;
      return `<li>${escapeHtml(location)} - ${escapeHtml(error.error)}</li>`;
    })
    .join("");
  return `<details class="diagnostics warning"><summary>Local parse diagnostics (${dataset.local.parseErrors.length})</summary><ol>${rows}</ol></details>`;
}

function downloadMenu(
  target:
    | "heatmap"
    | "chart"
    | "dashboard"
    | "roi"
    | "analytics-attribution"
    | "analytics-plugin"
    | "analytics-skill"
    | "analytics-messages",
): string {
  const labels: Record<typeof target, string> = {
    heatmap: "daily intensity",
    chart: "usage trend",
    dashboard: "dashboard",
    roi: "ROI",
    "analytics-attribution": "total usage history",
    "analytics-plugin": "plugins called",
    "analytics-skill": "skills used",
    "analytics-messages": "messages",
  };
  return chartDownloadMenu(target, labels[target]);
}

function chartDownloadMenu(target: string, title: string): string {
  const label = `Download ${escapeHtml(title)}`;
  return `<details class="download-menu"><summary aria-label="${label}" title="${label}"><svg class="download-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/></svg></summary><div class="download-panel"><button type="button" data-download-target="${target}" data-download-kind="svg">SVG</button><button type="button" data-download-target="${target}" data-download-kind="png">PNG</button></div></details>`;
}

function controlChevron(): string {
  return `<svg class="control-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.25 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"/></svg>`;
}

function githubLink(): string {
  return `<a class="github-link" href="https://github.com/EDM115/codex-usage-tool" target="_blank" rel="noreferrer" aria-label="Open codex-usage-tool on GitHub" title="GitHub repository"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 16 16" aria-hidden="true"><path d="M0 0h16v16H0z" fill="none"/><path fill="currentColor" d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656c0-.781.281-1.625.75-2.188c-.203-.515-.172-1.609.063-2.062c.625-.078 1.468.25 1.968.703c.594-.187 1.219-.281 1.985-.281c.765 0 1.39.094 1.953.265c.484-.437 1.344-.765 1.969-.687c.218.422.25 1.515.046 2.047c.5.593.766 1.39.766 2.203c0 1.922-1.453 3.375-3.547 3.64c.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03C16 3.61 12.406 0 7.984 0C3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156c-1.031 0-1.64-.562-2.078-1.609c-.172-.422-.36-.672-.719-.719c-.187-.015-.25-.093-.25-.187c0-.188.313-.328.625-.328c.453 0 .844.281 1.25.86c.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg></a>`;
}
