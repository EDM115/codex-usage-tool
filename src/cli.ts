#!/usr/bin/env bun
import type { CliOptions, PaymentHistory, SourceMode, PricingSource, UsageDataset } from "./types";
import type { ModelCatalog } from "./model-catalog";

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

import { buildDataset } from "./aggregate";
import { loadWhamAnalytics } from "./analytics-api";
import { resolveAuthFromHomes, deduplicateChatGptAccounts, hasEnvChatGptCredentials } from "./auth";
import { startAccountRequests, accountScope } from "./account-api";
import { resolveCodexHomes } from "./codex-homes";
import { namedCredentialValues } from "./credential-env";
import { outputProgressWeights, writeOutputs } from "./export";
import { mergeExternalCreditBalances, readExternalCreditBalances } from "./observations";
import { loadPayments } from "./payments";
import {
  isPlatformExportFilename,
  loadPlatformAnalytics,
  loadPlatformExports,
  mergePlatformSources,
} from "./platform-analytics";
import { platformSnapshots, type PlatformAnalytics } from "./platform-data";
import { loadPricing } from "./pricing";
import { ROLLOUT_PARSE_CACHE_VERSION } from "./parse-cache";
import { AccountApiProgress, CliProgress } from "./progress";
import { collectRolloutEvents } from "./rollouts";
import { parseSections, REPORT_SECTIONS, REPORT_SECTION_NAMES } from "./sections";
import { resolveUsageThemes, validateThemeChoice } from "./theme";
import { loadUsageDatasets, mergeUsageDatasets, resolvePortableAccountScopes } from "./usage-json";
import { compactNumber, money, pluralize } from "./util";

type PlatformCredential = {
  apiKey: string;
  source: "public" | "auto";
  label: string;
};
type PlatformInputs = { paths: string[]; sync: boolean; credentials: PlatformCredential[] };
const PLATFORM_KEY_NEEDED =
  "Platform analytics needs an API key, set OPENAI_ADMIN_KEY, CODEX_API_KEY or OPENAI_API_KEY (also accepts suffixed names), or use a saved Codex API-key login";

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.command === "help") {
    console.log(helpText());

    return;
  }

  const progress = new CliProgress({ silent: options.silent });
  try {
    await collect(options, progress);
  } finally {
    progress.stop();
  }
}

async function collect(options: CliOptions, progress: CliProgress) {
  const canSyncPlatform = !options.noApi && options.platformAnalytics !== false;
  const credentials = canSyncPlatform ? platformEnvCredentials() : [];
  const platform: PlatformInputs = {
    paths: resolvePlatformExports(options),
    sync: canSyncPlatform && (credentials.length > 0 || options.platformAnalytics === true),
    credentials,
  };
  const platformWeight = platform.sync ? 18 : platform.paths.length ? 2 : 0;

  const codexHomes = resolveCodexHomes(
    options.codexHomes,
    options.codexRoots,
    !options.noAutoDiscovery,
  );
  const accountWorkflow = codexHomes.length > 0 || (!options.noApi && hasEnvChatGptCredentials());
  progress.setSteps(globalProgressSteps(options, accountWorkflow, platformWeight));
  progress.step(
    `Resolved ${codexHomes.length} ${pluralize("Codex home", codexHomes.length)}`,
    codexHomes.length > 0 ? "success" : "neutral",
  );
  progress.status("Reading usage JSON inputs");
  const savedOutput = resolve(options.outDir, "usage-data.json");
  const inputFiles = [...options.usageJsons];
  if (
    !options.noHistory &&
    existsSync(savedOutput) &&
    !inputFiles.some((path) => resolve(path) === savedOutput)
  )
    inputFiles.push(savedOutput);
  let importedDatasets = loadUsageDatasets(inputFiles);
  progress.step(
    importedDatasets.length > 0
      ? `Loaded ${importedDatasets.length} ${pluralize("usage JSON", importedDatasets.length)}`
      : "No usage JSON inputs",
    importedDatasets.length > 0 ? "success" : "neutral",
  );
  const timezone = resolveUsageTimezone(codexHomes.length > 0, importedDatasets, options.timezone);

  if (
    !accountWorkflow &&
    importedDatasets.length === 0 &&
    !platform.paths.length &&
    !platform.credentials.length
  ) {
    if (platform.sync) throw new Error(PLATFORM_KEY_NEEDED);
    throw new Error(
      "No usage sources found, pass --codex-home, --codex-root, --usage-json or --platform-json, or configure credentials in .env",
    );
  }

  progress.status("Loading pricing table");
  const pricing = await loadPricing({
    source: options.pricingSource,
    pricingJson: options.pricingJson,
  });
  progress.step(`Pricing table : ${pricing.source}`);

  if (!accountWorkflow) {
    progress.status(
      options.paymentsJson ? "Reading payment override JSON" : "No payment override input",
    );
    const payments = options.paymentsJson
      ? await loadPayments({
          paymentsJson: options.paymentsJson,
          noApi: true,
          baseUrl: options.baseUrl,
          auth: null,
        })
      : undefined;
    progress.step(
      payments ? paymentStatus(payments) : "No payment override input",
      payments ? "success" : "neutral",
    );
    const themeResolution = importedDatasets.length
      ? resolveImportedTheme(importedDatasets, options.theme)
      : resolveUsageThemes([], options.theme);
    progress.step(`Theme : ${themeResolution?.themeChoice ?? importedDatasets[0]?.themeChoice}`);
    progress.status("Merging imported usage datasets");
    const dataset = importedDatasets.length
      ? mergeUsageDatasets(importedDatasets, {
          from: options.from,
          to: options.to,
          timezone,
          ...themeResolution,
          pricing,
          estimateModel: options.estimateModel,
          payments,
        })
      : buildDataset({
          profileResult: { fetched: false },
          events: [],
          codexHomes: [],
          sourceMode: options.source,
          from: options.from,
          to: options.to,
          timezone,
          localStats: { rolloutFiles: 0, sqliteDatabases: 0, sqliteThreads: 0, parseErrors: [] },
          pricing,
          estimateModel: options.estimateModel,
          payments,
          ...(themeResolution ?? resolveUsageThemes([], options.theme)),
        });
    progress.step(
      importedDatasets.length
        ? "Dataset built from usage JSON"
        : "Dataset ready for Platform analytics",
    );
    if (platformWeight) await addPlatformAnalytics(dataset, options, progress, platform);
    await writeDataset(dataset, options, progress, pricing.catalog);

    return;
  }

  progress.status("Resolving Codex credential stores");
  const resolvedAuth = await resolveAuthFromHomes(codexHomes, { skipKeyring: options.noApi });
  const accounts = deduplicateChatGptAccounts(resolvedAuth.credentials);
  const apiKeyHomes = resolvedAuth.credentials.filter(
    (credential) => credential.kind === "api-key",
  );
  if (platform.sync && options.platformAnalytics === true) {
    const stored = apiKeyHomes.flatMap(({ apiKey }, index): PlatformCredential[] => {
      const key = apiKey.trim();
      return key
        ? [
            {
              apiKey: key,
              source: "auto",
              label:
                apiKeyHomes.length === 1
                  ? "saved Codex API-key login"
                  : `saved Codex API-key login ${index + 1}`,
            },
          ]
        : [];
    });
    platform.credentials = uniquePlatformCredentials([...platform.credentials, ...stored]);
  }
  if (
    !codexHomes.length &&
    !accounts.length &&
    !importedDatasets.length &&
    !platform.paths.length &&
    !platform.credentials.length
  ) {
    throw new Error(
      [...resolvedAuth.diagnostics, "No usable ChatGPT credentials found in .env"].join("\n"),
    );
  }
  progress.step(
    accounts.length
      ? `Auth material found : ${accounts.length} ${pluralize("ChatGPT account", accounts.length)}${apiKeyHomes.length ? `, ${apiKeyHomes.length} API-key ${pluralize("home", apiKeyHomes.length)}` : ""}`
      : apiKeyHomes.length
        ? "API-key authentication found : using local usage, account APIs skipped"
        : "No account authentication found : using local usage",
    accounts.length || apiKeyHomes.length ? "success" : "neutral",
  );
  const authentication = {
    homes: codexHomes.map((home) => {
      const account = accounts.find((candidate) => candidate.sourceHomes.includes(home.path));
      return {
        homePath: home.path,
        homeLabel: home.label,
        mode:
          resolvedAuth.credentials.find((credential) => credential.sourceHome === home.path)
            ?.kind ?? ("unavailable" as const),
        accountId: account ? accountScope(account) : undefined,
      };
    }),
    diagnostics: resolvedAuth.diagnostics,
  };
  // Cache freshness requires an account scope recorded in the payment input itself
  const importedPaymentHistories = importedDatasets.map((dataset) => ({
    history: dataset.payments,
    generatedAt: dataset.generatedAt,
  }));
  importedDatasets = resolvePortableAccountScopes(importedDatasets, authentication.homes);
  const apiProgress = new AccountApiProgress(progress);
  const accountRequests = startAccountRequests({
    accounts,
    homes: codexHomes,
    options,
    importedDatasets,
    importedPaymentHistories,
    cacheDir: resolve(".cache", "codex-usage-tool"),
    progress: apiProgress,
  });
  const { profilePromise, paymentsPromise } = accountRequests;
  progress.status("Resolving report theme");
  const themeResolution = resolveUsageThemes(codexHomes, options.theme);
  progress.step(`Theme : ${themeResolution.themeChoice}`);
  let analyticsPromise: ReturnType<typeof loadWhamAnalytics> | undefined;
  const startAnalytics = (
    threads: Parameters<typeof loadWhamAnalytics>[0]["threads"],
    localDates: string[],
  ) => {
    if (analyticsPromise) return;
    analyticsPromise = accountRequests.startAnalytics(
      [...(threads ?? []), ...importedDatasets.flatMap((dataset) => dataset.local.threads ?? [])],
      localDates,
    );
    void analyticsPromise.catch(() => {});
  };
  const local =
    options.source === "backend"
      ? (() => {
          progress.step("Skipped local collection for backend source");

          return {
            events: [],
            timingSamples: [],
            auditFacts: [],
            delegationEdges: [],
            capabilityEvents: [],
            threads: [],
            rolloutFiles: 0,
            sqliteDatabases: 0,
            sqliteThreads: 0,
            parseErrors: [],
            coverage: {
              status: "unavailable" as const,
              discoveredFiles: 0,
              parsedFiles: 0,
              failedFiles: 0,
              malformedLines: 0,
              missingRoots: [],
            },
            cache: {
              version: ROLLOUT_PARSE_CACHE_VERSION,
              hits: 0,
              misses: 0,
              invalidations: 0,
              reusedBytes: 0,
            },
          };
        })()
      : await collectRolloutEvents({
          homes: codexHomes,
          timezone,
          from: options.from,
          to: options.to,
          progress,
          cacheDir: codexHomes.length ? resolve(".cache", "codex-usage-tool") : undefined,
          onDiscovered: ({ threads, dates }) => {
            if (options.from || dates.length) startAnalytics(threads, dates);
          },
        });

  apiProgress.show();
  const profileResult = await profilePromise;
  const profileSkipped =
    !profileResult.profile && (options.source === "local" || options.noApi || !accounts.length);
  progress.step(
    profileResult.profile
      ? "Profile data ready"
      : profileSkipped
        ? "Profile API skipped"
        : "Profile data unavailable",
    profileResult.profile ? "success" : profileSkipped ? "neutral" : "failure",
  );

  if (options.source === "backend" && !profileResult.profile) {
    throw new Error(
      `Backend source requested but Profile API data is unavailable : ${profileResult.error ?? (apiKeyHomes.length ? "API-key authentication supports local reporting, use --source local or hybrid" : "no usable ChatGPT account credential")}`,
    );
  }

  if (!analyticsPromise)
    startAnalytics(
      local.threads,
      local.events.map((event) => event.date),
    );
  apiProgress.show();
  const [payments, analytics] = await Promise.all([paymentsPromise, analyticsPromise!]);
  progress.step(
    paymentStatus(payments),
    payments.complete
      ? "success"
      : payments.sources.length === 0 || options.noApi
        ? "neutral"
        : "failure",
  );
  const whamRequestCount = accountRequests.requestCount();
  const analyticsSkipped = options.noApi || (!accounts.length && !options.analyticsJson);
  progress.step(
    analytics && !analytics.error
      ? `WHAM analytics ready${whamRequestCount ? ` [${whamRequestCount}/${whamRequestCount}]` : ""}`
      : analyticsSkipped
        ? "WHAM analytics skipped"
        : "WHAM analytics unavailable or partial",
    analytics && !analytics.error ? "success" : analyticsSkipped ? "neutral" : "failure",
  );

  progress.status("Aggregating daily, weekly, model and cost summaries");
  const currentDataset = buildDataset({
    profileResult,
    authentication,
    events: local.events,
    timingSamples: local.timingSamples.length ? local.timingSamples : undefined,
    auditFacts: local.auditFacts,
    delegationEdges: local.delegationEdges,
    capabilityEvents: local.capabilityEvents,
    codexHomes,
    sourceMode: options.source,
    from: options.from,
    to: options.to,
    timezone,
    localStats: {
      rolloutFiles: local.rolloutFiles,
      sqliteDatabases: local.sqliteDatabases,
      sqliteThreads: local.sqliteThreads,
      threads: local.threads,
      parseErrors: local.parseErrors,
      coverage: local.coverage,
      cache: local.cache,
    },
    pricing,
    estimateModel: options.estimateModel,
    ...themeResolution,
    analytics,
    payments: importedDatasets.length === 0 ? payments : undefined,
  });
  const dataset =
    importedDatasets.length > 0
      ? mergeUsageDatasets([currentDataset, ...importedDatasets], {
          from: options.from,
          to: options.to,
          timezone,
          pricing,
          estimateModel: options.estimateModel,
          payments,
        })
      : currentDataset;
  progress.step("Dataset built");

  if (platformWeight) await addPlatformAnalytics(dataset, options, progress, platform);
  await writeDataset(dataset, options, progress, pricing.catalog);
}

function uniquePlatformCredentials(credentials: PlatformCredential[]): PlatformCredential[] {
  const seen = new Set<string>();
  return credentials.filter(({ apiKey }) => {
    if (seen.has(apiKey)) return false;
    seen.add(apiKey);
    return true;
  });
}

function platformEnvCredentials(): PlatformCredential[] {
  return uniquePlatformCredentials(
    ["OPENAI_ADMIN_KEY", "CODEX_API_KEY", "OPENAI_API_KEY"].flatMap((base) =>
      namedCredentialValues(base, process.env).map(({ name, value }) => ({
        apiKey: value,
        source: base === "OPENAI_ADMIN_KEY" ? "public" : "auto",
        label: name,
      })),
    ),
  );
}

function resolvePlatformExports(options: CliOptions): string[] {
  const paths = new Map<string, string>();
  const add = (input: string) => {
    const path = resolve(input);
    let canonical = path;
    try {
      canonical = realpathSync(path);
    } catch {
      /* the importer reports unreadable explicit exports */
    }
    const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
    paths.delete(key);
    paths.set(key, path);
  };
  if (!options.noAutoDiscovery) {
    const dirs = new Set([
      resolve(),
      resolve("platform-exports"),
      resolve(options.outDir),
      resolve(options.outDir, "platform-exports"),
    ]);
    for (const dir of dirs) {
      try {
        const files = readdirSync(dir, { withFileTypes: true });
        for (const name of files
          .filter((entry) => entry.isFile() && isPlatformExportFilename(entry.name))
          .map((entry) => entry.name)
          .sort())
          add(resolve(dir, name));
      } catch (error) {
        if (
          !["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
      }
    }
  }
  for (const path of options.platformJsons) add(path);

  return [...paths.values()];
}

async function addPlatformAnalytics(
  dataset: UsageDataset,
  options: CliOptions,
  progress: CliProgress,
  platform: PlatformInputs,
) {
  const importCount = platform.paths.length;
  if (importCount)
    progress.status(`Reading ${importCount} Platform JSON ${pluralize("export", importCount)}`);
  const imported = importCount
    ? await loadPlatformExports(platform.paths, {
        from: options.from ?? undefined,
        to: options.to ?? undefined,
      })
    : undefined;
  const live: PlatformAnalytics[] = [];
  const credentialCount = platform.credentials.length;
  let networkAttempts = 0;
  if (credentialCount) {
    const today = new Date();
    const to = options.to ?? today.toISOString().slice(0, 10);
    const end = new Date(`${to}T00:00:00Z`);
    const year = end.getUTCFullYear() - 1;
    const month = end.getUTCMonth();
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const from =
      options.from ??
      new Date(Date.UTC(year, month, Math.min(lastDay, end.getUTCDate())))
        .toISOString()
        .slice(0, 10);
    for (const [index, credential] of platform.credentials.entries()) {
      const label =
        credentialCount > 1
          ? `Platform analytics ${index + 1}/${credentialCount} (${credential.label})`
          : "Platform analytics";
      progress.status(
        `Checking Platform analytics cache${credentialCount > 1 ? ` (${credential.label})` : ""}`,
      );
      let cachedDays: number | undefined;
      const snapshot = await loadPlatformAnalytics({
        apiKey: credential.apiKey,
        source: credential.source,
        cacheDir: resolve(".cache", "codex-usage-tool"),
        from,
        to,
        onRequestProgress: (completed, total, active) => {
          const first = cachedDays === undefined;
          cachedDays ??= completed;
          const detail = active[0]?.replace(/^Platform /, "") || (cachedDays ? `${cachedDays} cached` : "");
          progress.statusProgress(
            `${label} [${completed}/${total}]${detail ? ` · ${detail}` : ""}`,
            index + (total ? completed / total : 1),
            credentialCount,
            { log: first && cachedDays > 0 },
          );
        },
        onRequestsComplete: (count) => {
          networkAttempts += count;
        },
      });
      live.push({ ...snapshot, credentialLabel: credential.label });
    }
  }
  Object.assign(
    dataset,
    mergePlatformSources(
      [...live, ...platformSnapshots(dataset), imported],
      options.from,
      options.to,
    ),
  );
  if (platform.sync && !credentialCount) {
    progress.step(PLATFORM_KEY_NEEDED, "failure");

    return;
  }
  const sources = platformSnapshots(dataset);
  const status =
    sources.length && sources.every((source) => source.status === "available")
      ? "available"
      : sources.some((source) => source.available)
        ? "partial"
        : "unavailable";
  const summary =
    status === "available"
      ? "Platform analytics ready"
      : status === "partial"
        ? "Platform analytics partial"
        : "Platform analytics unavailable";
  const requests = credentialCount
    ? `, ${networkAttempts} network ${networkAttempts === 1 ? "request" : "requests"}`
    : "";
  const credential =
    credentialCount === 1
      ? `, using ${platform.credentials[0].label}`
      : credentialCount > 1
        ? `, using ${credentialCount} credentials`
        : "";
  const exports = importCount ? `, ${importCount} JSON ${pluralize("export", importCount)}` : "";
  progress.step(
    `${summary}${requests}${credential}${exports}`,
    status === "available" ? "success" : status === "partial" ? "neutral" : "failure",
  );
}

async function writeDataset(
  dataset: UsageDataset,
  options: CliOptions,
  progress: CliProgress,
  pricingCatalog: ModelCatalog,
): Promise<void> {
  if (options.creditUsdRate !== undefined) dataset.creditUsdRate = options.creditUsdRate;
  if (options.creditBalancesJson) {
    dataset.externalCreditBalances = mergeExternalCreditBalances([
      ...readExternalCreditBalances(options.creditBalancesJson),
      ...(dataset.externalCreditBalances ?? []),
    ]);
  }
  const result = await writeOutputs(dataset, resolve(options.outDir), {
    includePng: !options.noPng,
    reportOnly: options.command === "collect",
    sections: options.sections,
    pricingCatalog,
    progress,
  });

  progress.finish();
  console.log("");

  if (!options.silent) {
    console.log(
      `Wrote ${result.files.length} ${pluralize("file", result.files.length)} to ${resolve(options.outDir)}`,
    );
  }

  console.log(
    `Total tokens : ${compactNumber(dataset.summary.lifetimeTokens)}, local enriched : ${compactNumber(dataset.summary.localKnownTokens)}, estimated cost : ${money(dataset.summary.estimatedCostUsd)}, estimated cache savings : ${money(dataset.summary.cacheSavingsUsd)}`,
  );

  if (!options.silent) {
    const hasLocalSource =
      dataset.codexHomes.length > 0 ||
      dataset.local.rolloutFiles > 0 ||
      dataset.local.sqliteDatabases > 0 ||
      dataset.local.coverage.missingRoots.length > 0;
    if (
      hasLocalSource &&
      dataset.sourceMode !== "backend" &&
      dataset.local.coverage.status !== "complete"
    ) {
      const coverage = dataset.local.coverage;
      console.warn(
        `Local coverage warning : ${coverage.status}, parsed ${coverage.parsedFiles}/${coverage.discoveredFiles}, failed ${coverage.failedFiles}, malformed lines ${coverage.malformedLines}`,
      );
    }

    if (dataset.local.parseErrors.length > 0) {
      for (const error of dataset.local.parseErrors.slice(0, 5)) {
        console.warn(
          `Local parse warning : ${error.path}${error.line === undefined ? "" : `:${error.line}`} : ${error.error}`,
        );
      }

      if (dataset.local.parseErrors.length > 5) {
        console.warn(
          `Local parse warning : ${dataset.local.parseErrors.length - 5} more diagnostics are recorded in the portable JSON and HTML report`,
        );
      }
    }

    if (dataset.local.cache.readError) {
      console.warn(`Parser cache read warning : ${dataset.local.cache.readError}`);
    }

    if (dataset.local.cache.writeError) {
      console.warn(`Parser cache write warning : ${dataset.local.cache.writeError}`);
    }

    if (dataset.local.merge.legacyOverlaps > 0) {
      console.warn(
        `Portable overlap warning : ${dataset.local.merge.legacyOverlaps} legacy aggregate ${pluralize("overlap", dataset.local.merge.legacyOverlaps)} could only be handled conservatively because event identities were unavailable`,
      );
    }

    for (const diagnostic of dataset.authentication?.diagnostics ?? [])
      console.warn(`Authentication warning : ${diagnostic}`);

    if (dataset.profile?.error) {
      console.warn(`Profile API warning : ${dataset.profile.error}`);
    }

    if (dataset.pricing.warning) {
      console.warn(`Pricing warning : ${dataset.pricing.warning}`);
    }

    if (dataset.analytics?.error) {
      console.warn(`Analytics API warning : ${dataset.analytics.error}`);
    }
    const sources = platformSnapshots(dataset);
    for (const [index, platform] of sources.entries()) {
      const source =
        sources.length > 1 ? ` (${platform.credentialLabel ?? `source ${index + 1}`})` : "";
      for (const message of new Set(platform.issues.map((issue) => issue.message))) {
        console.warn(`Platform analytics warning${source} : ${message}`);
      }
    }

    for (const warning of result.warnings) {
      console.warn(warning);
    }
  }
}

function resolveImportedTheme(datasets: UsageDataset[], choice: CliOptions["theme"]) {
  if (!choice) {
    return undefined;
  }

  if (choice !== "config") {
    return resolveUsageThemes([], choice);
  }

  for (const dataset of datasets) {
    const option = dataset.availableThemes.find((theme) => theme.id === "config");

    if (option) {
      return {
        theme: option.theme,
        themeChoice: option.id,
        availableThemes: dataset.availableThemes,
      };
    }
  }

  throw new Error("--theme config requires a usable Codex config theme");
}

function resolveUsageTimezone(
  hasCodexHomes: boolean,
  datasets: UsageDataset[],
  requested?: string,
): string {
  const timezone =
    requested ?? (hasCodexHomes ? "Europe/Paris" : (datasets[0]?.timezone ?? "Europe/Paris"));
  const incompatible = datasets.find((dataset) => dataset.timezone !== timezone);

  if (incompatible) {
    throw new Error(
      `Usage JSON timezone ${incompatible.timezone} does not match ${timezone}, existing daily buckets cannot be rebucketed`,
    );
  }

  return timezone;
}

export function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    command: "help",
    codexHomes: [],
    codexRoots: [],
    usageJsons: [],
    platformJsons: [],
    noAutoDiscovery: false,
    noHistory: false,
    outDir: "outputs/codex-usage",
    from: null,
    to: null,
    source: "hybrid",
    noApi: false,
    baseUrl: "https://chatgpt.com/backend-api",
    pricingSource: "openai",
    estimateModel: undefined,
    noPng: false,
    silent: false,
    paymentsJson: undefined,
    sections: [...REPORT_SECTIONS],
  };

  if (args.length === 0) {
    options.command = "help";
  }

  const first = args[0];

  if (first && !first.startsWith("-")) {
    if (!["generate", "collect", "help"].includes(first)) {
      throw new Error(`Unknown command : ${first}`);
    }

    options.command = first as CliOptions["command"];
    args = args.slice(1);
  }

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = () => {
      const value = args[++i];

      if (!value) {
        throw new Error(`${arg} requires a value`);
      }

      return value;
    };
    switch (arg) {
      case "--codex-home":
        options.codexHomes.push(next());

        break;
      case "--codex-root":
        options.codexRoots.push(next());

        break;
      case "--usage-json":
        options.usageJsons.push(next());

        break;
      case "--no-auto-discovery":
        options.noAutoDiscovery = true;

        break;
      case "--refresh-payments":
        options.refreshPayments = true;
        break;
      case "--no-history":
        options.noHistory = true;

        break;
      case "--out":
        options.outDir = next();

        break;
      case "--from":
        options.from = validateDate(next(), "--from");

        break;
      case "--to":
        options.to = validateDate(next(), "--to");

        break;
      case "--timezone":
        options.timezone = next();

        break;
      case "--source":
        options.source = validateSource(next());

        break;
      case "--profile-json":
        options.profileJson = next();

        break;
      case "--payments-json":
        options.paymentsJson = next();

        break;
      case "--credit-balances-json":
        options.creditBalancesJson = next();

        break;
      case "--credit-usd-rate": {
        const rate = Number(next());
        if (!Number.isFinite(rate) || rate <= 0)
          throw new Error("--credit-usd-rate requires a positive USD amount per credit");
        options.creditUsdRate = rate;
        break;
      }
      case "--platform-analytics":
        options.platformAnalytics ??= true;

        break;
      case "--no-platform-analytics":
        options.platformAnalytics = false;

        break;
      case "--platform-json":
        options.platformJsons.push(next());

        break;
      case "--no-api":
        options.noApi = true;

        break;
      case "--base-url":
        options.baseUrl = next();

        break;
      case "--pricing-source":
        options.pricingSource = validatePricingSource(next());

        break;
      case "--pricing-json":
        options.pricingJson = next();

        break;
      case "--estimate-model":
        options.estimateModel = next();

        break;
      case "--no-png":
        options.noPng = true;

        break;
      case "--analytics-json":
        options.analyticsJson = next();

        break;
      case "--sections":
        options.sections = parseSections(next());

        break;
      case "--theme":
        options.theme = validateThemeChoice(next());

        break;
      case "--silent":
        options.silent = true;

        break;
      case "--help":
      case "-h":
        options.command = "help";

        break;
      default:
        throw new Error(`Unknown option : ${arg}`);
    }
  }

  return options;
}

function globalProgressSteps(
  options: CliOptions,
  hasLocalHomes: boolean,
  platformWeight: number,
): Array<{ weight: number }> {
  // Weights are relative progress-bar budget, not measurements of elapsed time. A loop updates its own `completed / total` fraction within this budget, so expensive local work stays visible without making the bar jump backwards when the number of rollout files is discovered at runtime
  if (!hasLocalHomes) {
    return [
      1, // Resolve the requested Codex homes (none for imported-only reports)
      1, // Read the usage JSON inputs
      1, // Load the pricing table
      1, // Read an optional payment override without discovering local auth
      1, // Resolve the report theme
      1, // Merge imported datasets
      ...(platformWeight ? [platformWeight] : []),
      ...outputProgressWeights({
        includePng: !options.noPng,
        reportOnly: options.command === "collect",
      }),
    ].map((weight) => ({ weight }));
  }

  const localWeights =
    options.source === "backend"
      ? [1] // Skip local collection when the backend is the only selected source
      : [
          2, // Read SQLite metadata databases and their thread rows
          2, // Scan the sessions and archived_sessions directory trees
          32, // Parse every rollout file, this is typically the longest local operation
        ];

  return [
    1, // Resolve Codex homes
    1, // Read optional usage JSON inputs
    1, // Load the pricing table
    1, // Read locally available authentication material
    1, // Resolve the report theme
    ...localWeights,
    1, // Fetch or read profile data
    2, // Fetch payment history or read explicit monthly overrides
    1, // Fetch or read WHAM analytics
    1, // Aggregate the final usage dataset
    ...(platformWeight ? [platformWeight] : []),
    ...outputProgressWeights({
      includePng: !options.noPng,
      reportOnly: options.command === "collect",
    }),
  ].map((weight) => ({ weight }));
}

function validateDate(value: string, flag: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${flag} must be YYYY-MM-DD`);
  }

  return value;
}

function validateSource(value: string): SourceMode {
  if (value === "hybrid" || value === "backend" || value === "local") {
    return value;
  }

  throw new Error("--source must be hybrid, backend or local");
}

function validatePricingSource(value: string): PricingSource {
  if (value === "bundled" || value === "openai" || value === "models.dev") {
    return value;
  }

  throw new Error("--pricing-source must be openai, bundled or models.dev");
}

function helpText(): string {
  return `Codex usage tool by EDM115

Usage :
  bun usage [generate|collect|help] [options]

Commands :
  generate   Collect data and write HTML, SVG, PNG, JSON and CSV outputs
  collect    Collect data and write JSON, HTML and CSV outputs without static images
             Includes platform-costs.csv when Platform Costs rows are available
  help       Show this help (default)

Data options :
  --codex-home <path>        Add a .codex directory, repeatable
  --codex-root <path>        Add a parent directory containing .codex, repeatable
  --usage-json <path>        Add a generated usage-data.json, repeatable
  --no-auto-discovery        Skip automatic Codex home and Platform JSON discovery
  --refresh-payments         Refresh payment history even if its seven-day cache is fresh
  --no-history               Do not reuse usage-data.json already in --out
  --source <mode>            hybrid (default) | backend | local
  --profile-json <path>      Use a saved /profiles/me JSON response
  --payments-json <path>     Override monthly USD spend with a {"YYYY-MM": amount} JSON object
  --credit-balances-json <path>  Import dated API Platform and Daybreak credit balances in USD
  --credit-usd-rate <amount>     Set the USD value per ChatGPT credit (reference default: 0.04)
  --platform-analytics       Enable live Platform analytics, include saved Codex API-key logins
                             Live by default with OPENAI_ADMIN_KEY, CODEX_API_KEY or OPENAI_API_KEY, including suffixed names
  --no-platform-analytics    Disable live Platform analytics, keep Platform JSON imports
  --platform-json <path>     Import a Platform Activity or Cost JSON export, repeatable, known filenames auto-discovered
  --no-api                   Disable Profile, WHAM analytics, payment and Platform API calls
  --base-url <url>           Default : https://chatgpt.com/backend-api

Filters :
  --from YYYY-MM-DD          Inclusive start date, portable inputs need event-level data
  --to YYYY-MM-DD            Inclusive end date, portable inputs need event-level data
  --timezone <tz>            Local .codex default : Europe/Paris, usage JSON keeps its timezone

Pricing :
  --pricing-source <source>  openai (default) | models.dev | bundled effective-dated history
  --pricing-json <path>      Custom flat current-date or effective-dated pricing JSON
  --estimate-model <model>   Explicit override for missing models, default follows historical primary models

Output :
  --out <path>               Output directory (default : outputs/codex-usage)
  --no-png                   Skip PNG export
  --analytics-json <path>    Use saved wham analytics JSON instead of calling the dashboard APIs
  --sections <list>          Report sections, comma-separated (all/all,-chats), default all
  --silent                   Hide action lines, file count and warnings, keep the progress bar and token summary

Theme :
  --theme <theme>            EDM115 | config | a built-in theme, defaults to config when usable, otherwise EDM115

Report sections :
  ${REPORT_SECTION_NAMES.join(", ")}

Examples :
  bun usage generate --codex-home C:\\Users\\EDM115\\.codex --out outputs\\codex-usage
  bun usage generate --codex-home C:\\Users\\EDM115\\.codex --codex-home D:\\Laptop\\.codex --from 2026-01-01
  bun usage generate --usage-json D:\\Shared\\usage-data.json --no-auto-discovery --out outputs\\codex-usage
  bun usage generate --usage-json D:\\Shared\\usage-data.json --payments-json D:\\Shared\\payments.json --no-api
  bun usage generate --codex-home C:\\Users\\EDM115\\.codex --usage-json D:\\Laptop\\usage-data.json
`;
}

function paymentStatus(history: PaymentHistory): string {
  const hasApi = history.sources.some(
    (source) => source.kind === "api" && source.status === "complete",
  );
  const hasJson = history.sources.some((source) => source.kind === "json");

  if (history.complete && hasApi && hasJson) {
    return "Payment history ready with explicit monthly overrides";
  }
  if (history.complete && hasApi) {
    return `Payment transaction history ready${history.diagnostics.importedHistoryHit ? " (reused from usage JSON)" : history.diagnostics.cacheHit ? " (cached, up to 7 days old)" : ""}`;
  }
  if (history.complete && hasJson) {
    return "Payment monthly overrides ready";
  }
  if (history.error) {
    return `Payment history unavailable or partial : ${history.error}`;
  }

  return "Payment history skipped";
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
