import type { ProgressSink } from "./progress";
import type { AuditFact, DelegationEdge } from "./local-audit";
import type { CachedRollout } from "./parse-cache";
import type {
  CapabilityUsageEvent,
  CodexHome,
  CyberAccessProgram,
  LocalThreadSummary,
  ThreadMetadata,
  TimingSample,
  TokenEvent,
} from "./types";

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

import { discoverFromSqlite } from "./sqlite";
import { isTimingSample, mergeTimingSamples } from "./observations";
import { createCapabilityEvidenceTracker, extractCapabilityUsageEvents } from "./capabilities";
import {
  auditCyberAccessProgram,
  auditIdentifier,
  auditNonNegativeInteger,
  auditTimestampMs,
  dailyAssistantMessageCoverage,
  delegationEdge,
  headroomAuditFacts,
  homeAuditIdentity,
  materializeAuditFact,
  mergeAuditFacts,
  mergeDelegationEdges,
  parentThreadFromSource,
  threadAuditIdentity,
  toolAuditFact,
  turnAuditFact,
  uniqueDelegationParents,
  withAuditHome,
} from "./local-audit";
import {
  loadRolloutParseCache,
  ROLLOUT_PARSE_CACHE_VERSION,
  rolloutFileState,
  saveRolloutParseCache,
} from "./parse-cache";
import {
  clampDate,
  dateKey,
  dirExists,
  normalizeBreakdown,
  pluralize,
  subtractBreakdown,
  walkFiles,
  ZERO_BREAKDOWN,
} from "./util";

export type RolloutCollection = {
  events: TokenEvent[];
  timingSamples: TimingSample[];
  capabilityEvents: CapabilityUsageEvent[];
  auditFacts: AuditFact[];
  delegationEdges: DelegationEdge[];
  threads: LocalThreadSummary[];
  rolloutFiles: number;
  sqliteDatabases: number;
  sqliteThreads: number;
  parseErrors: Array<{ path: string; line?: number; error: string }>;
  cache: {
    version: number;
    hits: number;
    misses: number;
    invalidations: number;
    reusedBytes: number;
    readError?: string;
    writeError?: string;
  };
  coverage: {
    status: "complete" | "partial" | "unavailable";
    discoveredFiles: number;
    parsedFiles: number;
    failedFiles: number;
    malformedLines: number;
    missingRoots: string[];
  };
};

type ParsedRollout = Omit<CachedRollout, "size" | "mtimeMs">;

export async function collectRolloutEvents(options: {
  homes: CodexHome[];
  timezone: string;
  from: string | null;
  to: string | null;
  progress?: ProgressSink;
  cacheDir?: string;
  onDiscovered?: (discovery: { threads: LocalThreadSummary[]; dates: string[] }) => void;
}): Promise<RolloutCollection> {
  const sqlite = discoverFromSqlite(options.homes, options.progress);
  const paths = new Set<string>(sqlite.rolloutPaths);
  const scanTargets = options.homes.flatMap((home) =>
    ["sessions", "archived_sessions"].map((subdir) => ({ home, subdir })),
  );
  const missingRoots: string[] = [];
  const discoveryErrors: Array<{ path: string; error: string }> = [];

  for (const [index, { home, subdir }] of scanTargets.entries()) {
    const message = `Scanning ${home.label}/${subdir}`;
    options.progress?.status(message);
    const root = join(home.path, subdir);

    if (dirExists(root)) {
      for (const file of walkFiles(
        root,
        (candidate) => /^rollout-.*\.jsonl(?:\.zst)?$/i.test(basename(candidate)),
        (path, error) =>
          discoveryErrors.push({
            path,
            error: error instanceof Error ? error.message : String(error),
          }),
      )) {
        paths.add(resolve(file));
      }
    } else {
      missingRoots.push(root);
    }

    options.progress?.statusProgress(message, index + 1, scanTargets.length);
  }

  options.progress?.statusDone(`Discovered ${paths.size} ${pluralize("rollout file", paths.size)}`);

  options.onDiscovered?.({
    threads: sqlite.threads,
    dates: [...paths].flatMap(
      (path) => basename(path).match(/^rollout-(\d{4}-\d{2}-\d{2})T/)?.[1] ?? [],
    ),
  });

  const parseErrors: Array<{ path: string; line?: number; error: string }> = [...discoveryErrors];
  const eventMap = new Map<string, TokenEvent>();
  const timingSamples: TimingSample[] = [];
  const auditFacts: AuditFact[] = [];
  const messageCoverage: Extract<AuditFact, { kind: "assistant-message-coverage" }>[] = [];
  const delegationEvidence = [...sqlite.delegationEdges];
  const sqliteChildren = new Set(sqlite.delegationEdges.map(({ childThreadId }) => childThreadId));
  const capabilityEventMap = new Map<string, CapabilityUsageEvent>();
  const parseCache = loadRolloutParseCache(options.cacheDir);
  const cacheStats: RolloutCollection["cache"] = {
    version: ROLLOUT_PARSE_CACHE_VERSION,
    hits: 0,
    misses: 0,
    invalidations: 0,
    reusedBytes: 0,
    readError: parseCache.readError,
  };

  if (paths.size === 0) {
    options.progress?.statusDone(`Processed 0/0 ${pluralize("source", 0)}`);
  }

  let rolloutIndex = 0;
  let parsedFiles = 0;
  let failedFiles = discoveryErrors.length;

  for (const rolloutPath of paths) {
    rolloutIndex += 1;
    const message = `Processing source ${rolloutIndex}/${paths.size} : ${basename(rolloutPath)}`;
    options.progress?.status(message);

    const fileState = rolloutFileState(rolloutPath);

    if (!fileState) {
      failedFiles += 1;
      options.progress?.statusProgress(message, rolloutIndex, paths.size);

      continue;
    }

    const home = homeForRollout(
      options.homes,
      rolloutPath,
      sqlite.homeByRolloutPath.get(rolloutPath),
    );

    const cached = parseCache.entries.get(rolloutPath);
    const unchanged =
      cached && cached.size === fileState.size && cached.mtimeMs === fileState.mtimeMs
        ? cached
        : undefined;
    let parsedRollout: ParsedRollout;

    if (
      unchanged &&
      (unchanged.turnDimensions || !unchanged.auditFacts.some((fact) => fact.kind === "turn"))
    ) {
      parsedRollout = unchanged;
      cacheStats.hits += 1;
      cacheStats.reusedBytes += fileState.size;
    } else {
      if (cached) {
        cacheStats.invalidations += 1;
      } else {
        cacheStats.misses += 1;
      }

      try {
        parsedRollout = await parseRolloutFile({
          rolloutPath,
          home,
          metadataByThreadId: sqlite.metadataByThreadId,
        });
        parseCache.entries.set(rolloutPath, { ...fileState, ...parsedRollout });
      } catch (error) {
        failedFiles += 1;
        parseErrors.push({
          path: rolloutPath,
          error: error instanceof Error ? error.message : String(error),
        });
        if (!unchanged) {
          options.progress?.statusProgress(message, rolloutIndex, paths.size);
          continue;
        }
        parsedRollout = unchanged;
        cacheStats.reusedBytes += fileState.size;
      }
    }

    parsedFiles += 1;
    parseErrors.push(...parsedRollout.parseErrors);
    for (const sample of parsedRollout.timingSamples) {
      timingSamples.push({ ...sample, date: dateKey(sample.observedAt, options.timezone) });
    }
    const auditHome = homeAuditIdentity(home);
    for (const fact of parsedRollout.auditFacts) {
      if (fact.kind === "assistant-message-coverage") messageCoverage.push(fact);
      else auditFacts.push(materializeAuditFact(withAuditHome(fact, auditHome), options.timezone));
    }
    for (const edge of parsedRollout.delegationEdges) {
      if (!sqliteChildren.has(edge.childThreadId)) delegationEvidence.push(edge);
    }

    for (const cachedEvent of parsedRollout.events) {
      const event = materializeTokenEvent(cachedEvent, home, options.timezone);

      if (!clampDate(event.date, options.from, options.to)) {
        continue;
      }

      if (!eventMap.has(event.eventId)) {
        eventMap.set(event.eventId, event);
      }
    }

    for (const cachedEvent of parsedRollout.capabilityEvents) {
      const event = materializeCapabilityEvent(cachedEvent, home, options.timezone);

      if (
        clampDate(event.date, options.from, options.to) &&
        !capabilityEventMap.has(event.eventId)
      ) {
        capabilityEventMap.set(event.eventId, event);
      }
    }

    options.progress?.statusProgress(message, rolloutIndex, paths.size);
  }

  if (paths.size > 0) {
    options.progress?.statusDone(
      `Processed ${paths.size}/${paths.size} ${pluralize("source", paths.size)}`,
    );
  }

  const prunedCache = pruneCacheEntries(parseCache.entries, options.homes, paths);
  if (
    prunedCache ||
    cacheStats.misses > 0 ||
    cacheStats.invalidations > 0 ||
    !parseCache.loadedCompressed
  ) {
    cacheStats.writeError = saveRolloutParseCache(options.cacheDir, parseCache);
  }
  for (const fact of sqlite.auditFacts)
    auditFacts.push(materializeAuditFact(fact, options.timezone));
  for (const fact of dailyAssistantMessageCoverage(messageCoverage, options.timezone))
    auditFacts.push(fact);
  const delegationEdges = mergeDelegationEdges(delegationEvidence);
  const parentByChild = uniqueDelegationParents(delegationEdges);

  return {
    events: [...eventMap.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    timingSamples: mergeTimingSamples(timingSamples, options.from, options.to) ?? [],
    auditFacts: mergeAuditFacts(auditFacts, options.from, options.to),
    delegationEdges,
    capabilityEvents: [...capabilityEventMap.values()].sort((a, b) =>
      a.timestamp.localeCompare(b.timestamp),
    ),
    threads: sqlite.threads.map((thread) => ({
      ...thread,
      parentThreadId: parentByChild.get(thread.threadId),
    })),
    rolloutFiles: paths.size,
    sqliteDatabases: sqlite.sqliteDatabases,
    sqliteThreads: sqlite.sqliteThreads,
    parseErrors,
    cache: cacheStats,
    coverage: {
      status:
        paths.size === 0
          ? "unavailable"
          : failedFiles > 0 ||
              parseErrors.length > 0 ||
              missingRoots.some((root) => basename(root).toLowerCase() === "sessions")
            ? "partial"
            : "complete",
      discoveredFiles: paths.size,
      parsedFiles,
      failedFiles,
      malformedLines: parseErrors.filter((error) => error.line !== undefined).length,
      missingRoots,
    },
  };
}

async function parseRolloutFile(args: {
  rolloutPath: string;
  home: CodexHome;
  metadataByThreadId: Map<string, ThreadMetadata>;
}): Promise<ParsedRollout> {
  const out: TokenEvent[] = [];
  const timingSamples: TimingSample[] = [];
  const capabilityEvents: CapabilityUsageEvent[] = [];
  const auditFacts: AuditFact[] = [];
  const delegationEdges: DelegationEdge[] = [];
  const auditHome = homeAuditIdentity(args.home);
  const assistantItems = new Map<string, { minute: number; measured: boolean; model?: string }>();
  const parseErrors: Array<{ path: string; line?: number; error: string }> = [];
  const capabilityTracker = createCapabilityEvidenceTracker();
  const lines = readJsonlLines(args.rolloutPath);
  let threadId = threadIdFromFilename(args.rolloutPath);
  let currentModel: string | undefined;
  let currentModelAttribution: TokenEvent["modelAttribution"];
  let currentReasoningEffort: string | undefined;
  let currentReasoningEffortAttribution: TokenEvent["reasoningEffortAttribution"];
  let currentServiceTier: string | undefined;
  let currentCyberAccessProgram: CyberAccessProgram = "standard";
  let recordedThreadTier: string | undefined;
  let recordedSessionProgram: CyberAccessProgram | undefined;
  let recordedTurnContext:
    | { id: string; model?: string; effort?: string; tier?: string; program?: CyberAccessProgram }
    | undefined;
  let currentSource: string | undefined;
  const pendingTierEvents = new Map<string, TokenEvent[]>();
  let previousTotal = ZERO_BREAKDOWN;
  let previousLastSignature: string | undefined;
  let previousTotalSignature: string | undefined;
  let sawSessionMeta = false;
  let suppressingForkCopies = false;
  let forkCopyAnchorMs = 0;
  let forkStartedAt: number | undefined;
  let spawnedThread = false;
  let activeTurn: { id: string; outputTokens: number } | undefined;

  function recordTiming(
    kind: TimingSample["kind"],
    key: string[],
    completedAt: number,
    outputTokens: number,
    durationMs: number,
    timeToFirstTokenMs?: number,
  ): boolean {
    if (auditTimestampMs(completedAt) === undefined) return false;
    const observedAt = new Date(completedAt).toISOString();
    const id = createHash("sha256")
      .update(JSON.stringify([kind, threadId, ...key]))
      .digest("hex");
    const sample = {
      id,
      kind,
      observedAt,
      date: observedAt.slice(0, 10),
      durationMs,
      outputTokens,
      timeToFirstTokenMs,
    };
    if (!isTimingSample(sample)) return false;
    timingSamples.push(sample);
    return true;
  }

  function setCurrentModel(
    nextModel: string | undefined,
    attribution?: TokenEvent["modelAttribution"],
  ): void {
    if (nextModel && nextModel !== currentModel) {
      currentServiceTier = undefined;
      recordedThreadTier = undefined;
    }

    currentModel = nextModel;
    currentModelAttribution = nextModel ? attribution : undefined;
  }

  let index = -1;

  for await (const rawLine of lines) {
    index += 1;
    const line = rawLine.trim();

    if (!line) {
      continue;
    }

    let parsed: any;

    try {
      parsed = JSON.parse(line);
    } catch (error) {
      activeTurn = undefined;
      recordedTurnContext = undefined;
      recordedThreadTier = undefined;
      parseErrors.push({
        path: args.rolloutPath,
        line: index + 1,
        error: error instanceof Error ? error.message : String(error),
      });

      continue;
    }

    const type = parsed.type;
    const payload = parsed.payload ?? parsed;

    if (type === "session_meta") {
      if (sawSessionMeta) {
        continue;
      }

      sawSessionMeta = true;
      threadId = payload.id ?? payload.session_id ?? threadId;
      const spawnEdge = delegationEdge(parentThreadFromSource(payload.source), threadId);
      const edge = spawnEdge ?? delegationEdge(payload.parent_thread_id, threadId);
      if (edge) delegationEdges.push(edge);
      spawnedThread = spawnEdge !== undefined;
      const metadata = args.metadataByThreadId.get(threadId);
      const metaModel = firstString(payload.model);

      if (metaModel) {
        setCurrentModel(metaModel, "observed");
      } else if (!currentModel && metadata?.model) {
        setCurrentModel(metadata.model, "metadata");
      }

      const metaReasoningEffort = firstString(payload.reasoning_effort, payload.reasoningEffort);

      if (metaReasoningEffort) {
        currentReasoningEffort = metaReasoningEffort;
        currentReasoningEffortAttribution = "observed";
      } else if (!currentReasoningEffort && metadata?.reasoningEffort) {
        currentReasoningEffort = metadata.reasoningEffort;
        currentReasoningEffortAttribution = "metadata";
      }

      currentSource = firstString(payload.originator, payload.thread_source, metadata?.source);
      recordedSessionProgram = auditCyberAccessProgram(
        payload.cyber_access_program ?? payload.cyberAccessProgram,
      );
      currentCyberAccessProgram = recordedSessionProgram ?? "standard";
      recordedThreadTier = firstString(payload.service_tier, payload.serviceTier);
      const metaTimestampMs = timestampMs(parsed.timestamp);

      if (
        metaTimestampMs !== undefined &&
        (spawnedThread || typeof payload.forked_from_id === "string")
      ) {
        suppressingForkCopies = true;
        forkCopyAnchorMs = metaTimestampMs;
        forkStartedAt = metaTimestampMs;
      }

      continue;
    }

    const recordTime = timestampMs(parsed.timestamp);
    if (suppressingForkCopies && recordTime !== undefined) {
      const startedSpawn =
        spawnedThread &&
        type === "event_msg" &&
        payload?.type === "task_started" &&
        auditIdentifier(payload.turn_id) &&
        recordTime >= (forkStartedAt ?? 0);
      if (startedSpawn || recordTime - forkCopyAnchorMs >= 1_000) {
        suppressingForkCopies = false;
      } else {
        forkCopyAnchorMs = recordTime;
      }
    }

    if (suppressingForkCopies && !(type === "event_msg" && payload?.type === "token_count")) {
      continue;
    }

    const canRecordAudit =
      !suppressingForkCopies &&
      (forkStartedAt === undefined || (recordTime !== undefined && recordTime >= forkStartedAt));
    if (type === "compacted" && canRecordAudit) {
      const base = threadAuditIdentity("compaction", threadId, recordTime, recordTime);
      if (base) auditFacts.push({ ...base, kind: "compaction" });
    }

    if (!suppressingForkCopies) {
      capabilityEvents.push(
        ...extractCapabilityUsageEvents({
          parsed,
          payload,
          lineIndex: index,
          rolloutPath: args.rolloutPath,
          homePath: args.home.path,
          homeLabel: args.home.label,
          threadId,
          timezone: "UTC",
          tracker: capabilityTracker,
        }),
      );
    }

    if (type === "turn_context") {
      if (activeTurn && typeof payload.turn_id === "string" && payload.turn_id !== activeTurn.id)
        activeTurn = undefined;
      const program = auditCyberAccessProgram(
        payload.cyber_access_program ?? payload.cyberAccessProgram,
      );
      currentCyberAccessProgram = program ?? "standard";
      const turnId = auditIdentifier(payload.turn_id ?? activeTurn?.id);
      const turnModel = firstString(payload.model);

      if (turnModel) {
        setCurrentModel(turnModel, "observed");
      }

      const turnReasoningEffort = firstString(
        payload.reasoning_effort,
        payload.reasoningEffort,
        payload.effort,
      );

      if (turnReasoningEffort) {
        currentReasoningEffort = turnReasoningEffort;
        currentReasoningEffortAttribution = "observed";
      }
      if (turnId)
        recordedTurnContext = {
          id: turnId,
          model: turnModel,
          effort: turnReasoningEffort,
          tier: firstString(payload.service_tier, payload.serviceTier),
          program,
        };

      continue;
    }

    if (type === "event_msg" && payload?.type === "thread_settings_applied") {
      const settings = payload.thread_settings ?? payload.threadSettings ?? {};
      const collaborationSettings =
        settings.collaboration_mode?.settings ?? settings.collaborationMode?.settings ?? {};
      const settingsModel = firstString(settings.model, collaborationSettings.model);

      if (settingsModel) {
        setCurrentModel(settingsModel, "observed");
      }

      const settingsReasoningEffort = firstString(
        settings.reasoning_effort,
        settings.reasoningEffort,
        collaborationSettings.reasoning_effort,
        collaborationSettings.reasoningEffort,
      );

      if (settingsReasoningEffort) {
        currentReasoningEffort = settingsReasoningEffort;
        currentReasoningEffortAttribution = "observed";
      }
      const nextServiceTier = firstString(
        settings.service_tier,
        settings.serviceTier,
        collaborationSettings.service_tier,
        collaborationSettings.serviceTier,
      );
      recordedThreadTier = nextServiceTier;

      if (nextServiceTier && currentModel) {
        for (const event of pendingTierEvents.get(currentModel) ?? []) {
          event.serviceTier = nextServiceTier;
          event.serviceTierInferred = true;
          event.serviceTierAttribution = "inferred";
        }

        pendingTierEvents.delete(currentModel);
        currentServiceTier = nextServiceTier;
      }

      continue;
    }

    if (type !== "event_msg") continue;

    if (payload?.type === "task_started") {
      activeTurn =
        typeof payload.turn_id === "string" && payload.turn_id
          ? { id: payload.turn_id, outputTokens: 0 }
          : undefined;
    } else if (
      payload?.type === "task_complete" ||
      payload?.type === "task_failed" ||
      payload?.type === "turn_aborted"
    ) {
      const turn = activeTurn;
      if (turn && (payload.turn_id === turn.id || payload.turn_id == null)) activeTurn = undefined;
      if (
        payload.type === "task_complete" &&
        turn &&
        payload.turn_id === turn.id &&
        typeof payload.duration_ms === "number"
      ) {
        const ttft = payload.time_to_first_token_ms;
        const timeToFirstTokenMs =
          Number.isSafeInteger(ttft) && ttft >= 0 && ttft <= payload.duration_ms ? ttft : undefined;
        recordTiming(
          "turn",
          [turn.id],
          timestampMs(parsed.timestamp) ?? 0,
          turn.outputTokens,
          payload.duration_ms,
          timeToFirstTokenMs,
        );
      }
      if (canRecordAudit) {
        const outcome =
          payload.type === "turn_aborted"
            ? "interrupted"
            : payload.type === "task_failed"
              ? "failed"
              : "completed";
        const turnId = payload.turn_id ?? turn?.id;
        const matchedContext = recordedTurnContext?.id === turnId ? recordedTurnContext : undefined;
        const matchedTurn = matchedContext || (turn !== undefined && turn.id === turnId);
        const fact = turnAuditFact(threadId, turnId, recordTime, outcome, {
          durationMs: payload.duration_ms,
          timeToFirstTokenMs: payload.time_to_first_token_ms,
          model:
            firstString(payload.model) ??
            matchedContext?.model ??
            (currentModelAttribution === "observed" ? currentModel : undefined),
          effort:
            firstString(payload.reasoning_effort, payload.reasoningEffort, payload.effort) ??
            matchedContext?.effort ??
            (currentReasoningEffortAttribution === "observed" ? currentReasoningEffort : undefined),
          serviceTier:
            firstString(payload.service_tier, payload.serviceTier) ??
            matchedContext?.tier ??
            (matchedTurn ? recordedThreadTier : undefined),
          cyberAccessProgram:
            auditCyberAccessProgram(payload.cyber_access_program ?? payload.cyberAccessProgram) ??
            matchedContext?.program ??
            (matchedTurn ? recordedSessionProgram : undefined),
        });
        if (fact) auditFacts.push(fact);
      }
    } else if (payload?.type === "item_completed" && payload.item?.type === "AgentMessage") {
      const {
        item,
        turn_id: turnId,
        started_at_ms: startedAt,
        completed_at_ms: completedAt,
        content_token_count: outputTokens,
      } = payload;
      let measured = false;
      if (
        typeof item.id === "string" &&
        item.id &&
        typeof turnId === "string" &&
        turnId &&
        Number.isSafeInteger(startedAt) &&
        startedAt > 0
      ) {
        measured = recordTiming(
          "assistant-message",
          [turnId, item.id],
          completedAt,
          outputTokens,
          completedAt - startedAt,
        );
      }
      const observedAt = auditTimestampMs(completedAt) ?? recordTime;
      if (
        canRecordAudit &&
        observedAt !== undefined &&
        auditIdentifier(turnId) &&
        auditIdentifier(item.id)
      ) {
        const key = `${turnId}\t${item.id}`;
        const minute = Math.floor(observedAt / 60_000) * 60_000;
        const previous = assistantItems.get(key);
        const model =
          currentModelAttribution === "observed" ? auditIdentifier(currentModel) : undefined;
        if (!previous || (!previous.measured && measured))
          assistantItems.set(key, { minute, measured, model: previous?.model ?? model });
      }
    } else if (payload?.type === "item_completed" && canRecordAudit) {
      const fact = toolAuditFact(
        threadId,
        payload.turn_id ?? activeTurn?.id,
        payload.item,
        recordTime,
        payload.started_at_ms,
        payload.completed_at_ms,
      );
      if (fact) auditFacts.push(fact);
    }

    if (payload?.type !== "token_count") {
      continue;
    }

    if (canRecordAudit)
      auditFacts.push(
        ...headroomAuditFacts(payload.rate_limits ?? payload.rateLimits, recordTime, auditHome),
      );

    const info = payload.info;

    if (!info) {
      continue;
    }

    const total = normalizeBreakdown(info.total_token_usage ?? info.totalTokenUsage);
    const explicitLast = info.last_token_usage ?? info.lastTokenUsage;
    const last = explicitLast
      ? normalizeBreakdown(explicitLast)
      : subtractBreakdown(total, previousTotal);
    previousTotal = total;

    if (explicitLast) {
      const lastSignature = breakdownSignature(last);
      const totalSignature = breakdownSignature(total);

      if (lastSignature === previousLastSignature && totalSignature === previousTotalSignature) {
        continue;
      }

      previousLastSignature = lastSignature;
      previousTotalSignature = totalSignature;
    }

    if (last.totalTokens <= 0) {
      continue;
    }

    const timestamp = String(parsed.timestamp ?? new Date().toISOString());

    if (suppressingForkCopies) {
      continue;
    }

    const contextWindow = numberOrUndefined(info.model_context_window ?? info.modelContextWindow);
    if (
      canRecordAudit &&
      contextWindow &&
      Number.isSafeInteger(contextWindow) &&
      contextWindow > 0
    ) {
      const inputTokens = auditNonNegativeInteger(
        explicitLast?.input_tokens ?? explicitLast?.inputTokens,
      );
      const base =
        inputTokens === undefined
          ? undefined
          : threadAuditIdentity(
              "context",
              threadId,
              recordTime,
              recordTime,
              breakdownSignature(total),
              breakdownSignature(last),
            );
      if (base && inputTokens !== undefined)
        auditFacts.push({ ...base, kind: "context", inputTokens, windowTokens: contextWindow });
    }

    const eventDate = dateKey(timestamp, "UTC");
    const metadata = args.metadataByThreadId.get(threadId);
    const model = firstString(currentModel, metadata?.model, "unknown") ?? "unknown";
    const reasoningEffort = firstString(currentReasoningEffort, metadata?.reasoningEffort);
    const eventId = `${threadId}|${timestamp}|${index}|${last.totalTokens}|${last.inputTokens}|${last.outputTokens}`;
    const event: TokenEvent = {
      eventId,
      homePath: args.home.path,
      homeLabel: args.home.label,
      rolloutPath: args.rolloutPath,
      threadId,
      timestamp,
      date: eventDate,
      model,
      modelAttribution: currentModel
        ? (currentModelAttribution ?? "observed")
        : metadata?.model
          ? "metadata"
          : "missing",
      reasoningEffort,
      reasoningEffortAttribution: currentReasoningEffort
        ? (currentReasoningEffortAttribution ?? "observed")
        : metadata?.reasoningEffort
          ? "metadata"
          : "missing",
      serviceTier: currentServiceTier,
      serviceTierAttribution: currentServiceTier ? "observed" : "missing",
      cyberAccessProgram: currentCyberAccessProgram,
      source: currentSource ?? metadata?.source,
      planType: firstString(payload.rate_limits?.plan_type, payload.rateLimits?.planType),
      breakdown: last,
      modelContextWindow: contextWindow,
    };
    out.push(event);
    if (activeTurn) activeTurn.outputTokens += last.outputTokens;

    if (!event.serviceTier) {
      const pending = pendingTierEvents.get(model) ?? [];
      pending.push(event);
      pendingTierEvents.set(model, pending);
    }
  }

  const assistantMinutes = new Map<
    string,
    Extract<AuditFact, { kind: "assistant-message-coverage" }>
  >();
  for (const { minute, measured, model } of assistantItems.values()) {
    const key = JSON.stringify([minute, model]);
    const bucket = assistantMinutes.get(key);
    if (bucket) {
      bucket.recordedItems += 1;
      if (measured) bucket.measuredItems += 1;
    } else {
      const base = threadAuditIdentity(
        "assistant-message-coverage",
        threadId,
        minute,
        minute,
        ...(model ? [model] : []),
      );
      if (base)
        assistantMinutes.set(key, {
          ...base,
          kind: "assistant-message-coverage",
          recordedItems: 1,
          measuredItems: measured ? 1 : 0,
          ...(model ? { model } : {}),
        });
    }
  }
  for (const fact of assistantMinutes.values()) auditFacts.push(fact);

  return {
    events: out,
    timingSamples,
    capabilityEvents,
    auditFacts,
    turnDimensions: true,
    delegationEdges,
    parseErrors,
  };
}

async function* readJsonlLines(path: string): AsyncGenerator<string> {
  // Bun 1.4's node:readline treats U+2028 inside valid JSON strings as a line boundary, JSONL records are separated only on physical LF or CRLF delimiters here
  const fragments: string[] = [];

  const chunks = /\.zst$/i.test(path)
    ? Bun.file(path)
        .stream()
        .pipeThrough(new DecompressionStream("zstd" as CompressionFormat))
        .pipeThrough(new TextDecoderStream())
    : createReadStream(path, { encoding: "utf8" });

  for await (const chunk of chunks) {
    const text = String(chunk);
    let start = 0;
    let end = text.indexOf("\n", start);

    while (end !== -1) {
      fragments.push(text.slice(start, end));
      const line = fragments.join("");
      fragments.length = 0;
      yield line.endsWith("\r") ? line.slice(0, -1) : line;
      start = end + 1;
      end = text.indexOf("\n", start);
    }

    if (start < text.length) {
      fragments.push(text.slice(start));
    }
  }

  if (fragments.length > 0) {
    const line = fragments.join("");
    yield line.endsWith("\r") ? line.slice(0, -1) : line;
  }
}

function materializeTokenEvent(event: TokenEvent, home: CodexHome, timezone: string): TokenEvent {
  return {
    ...event,
    homePath: home.path,
    homeLabel: home.label,
    date: dateKey(event.timestamp, timezone),
  };
}

function materializeCapabilityEvent(
  event: CapabilityUsageEvent,
  home: CodexHome,
  timezone: string,
): CapabilityUsageEvent {
  return {
    ...event,
    homePath: home.path,
    homeLabel: home.label,
    date: dateKey(event.timestamp, timezone),
  };
}

function pruneCacheEntries(
  entries: Map<string, unknown>,
  homes: CodexHome[],
  livePaths: ReadonlySet<string>,
): boolean {
  const roots = homes.map(({ path }) => homePathPrefix(path));
  const normalizedLivePaths = new Set([...livePaths].map(normalizedLocalPath));
  let pruned = false;

  for (const path of entries.keys()) {
    const normalized = normalizedLocalPath(path);

    if (roots.some((root) => normalized.startsWith(root)) && !normalizedLivePaths.has(normalized)) {
      entries.delete(path);
      pruned = true;
    }
  }
  return pruned;
}

function homeForRollout(
  homes: CodexHome[],
  rolloutPath: string,
  sqliteHome?: CodexHome,
): CodexHome {
  const normalized = normalizedLocalPath(rolloutPath);
  let match: CodexHome | undefined;
  let matchingLength = 0;
  for (const home of homes) {
    const prefix = homePathPrefix(home.path);
    if (prefix.length > matchingLength && normalized.startsWith(prefix)) {
      match = home;
      matchingLength = prefix.length;
    }
  }

  return match ?? sqliteHome ?? { path: dirname(rolloutPath), label: "external" };
}

function normalizedLocalPath(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function homePathPrefix(path: string): string {
  const directory = normalizedLocalPath(path);
  return directory.endsWith(sep) ? directory : `${directory}${sep}`;
}

function threadIdFromFilename(file: string): string {
  const name = basename(file);
  const match = name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);

  return match?.[1] ?? name;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  return undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return undefined;
}

function timestampMs(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const parsed = Date.parse(value);

  return Number.isNaN(parsed) ? undefined : parsed;
}

function breakdownSignature(value: TokenEvent["breakdown"]): string {
  return `${value.totalTokens}|${value.inputTokens}|${value.cachedInputTokens}|${value.outputTokens}|${value.reasoningOutputTokens}`;
}
