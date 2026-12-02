import { readFileSync } from "node:fs";

import type { CreditBalanceObservation, ExternalCreditBalance, TimingSample } from "./types";
import { clampDate } from "./util";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function observationTime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  const iso = new Date(timestamp).toISOString();
  return value === iso || value === iso.slice(0, 10) || value === iso.replace(/\.000Z$/, "Z")
    ? iso
    : undefined;
}

export function codexCreditBalance(value: unknown): number | undefined {
  const amount =
    typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  return typeof amount === "number" && Number.isFinite(amount) ? amount : undefined;
}

export function isCreditBalanceObservation(value: unknown): value is CreditBalanceObservation {
  return (
    record(value) &&
    observationTime(value.observedAt) !== undefined &&
    typeof value.balance === "number" &&
    Number.isFinite(value.balance)
  );
}

export function isExternalCreditBalance(value: unknown): value is ExternalCreditBalance {
  return (
    record(value) &&
    (value.wallet === "api-platform" || value.wallet === "daybreak") &&
    typeof value.label === "string" &&
    Boolean(value.label.trim()) &&
    value.label.length <= 100 &&
    isCreditBalanceObservation(value)
  );
}

export function mergeCreditObservations<T extends CreditBalanceObservation>(
  observations: T[],
  walletKey: (row: T) => string = () => "",
): T[] | undefined {
  const balances = new Map<string, T>();
  for (const row of observations) {
    const observedAt = observationTime(row.observedAt);
    if (!observedAt) continue;
    const key = JSON.stringify([walletKey(row), observedAt]);
    if (!balances.has(key)) balances.set(key, { ...row, observedAt });
  }
  return balances.size
    ? [...balances.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    : undefined;
}

export function mergeExternalCreditBalances(
  rows: ExternalCreditBalance[],
): ExternalCreditBalance[] | undefined {
  return mergeCreditObservations(
    rows.map(({ wallet, label, observedAt, balance }) => ({
      wallet,
      label: label.trim(),
      observedAt,
      balance,
    })),
    (row) => JSON.stringify([row.wallet, row.label]),
  );
}

export function readExternalCreditBalances(path: string): ExternalCreditBalance[] {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(value) || !value.every(isExternalCreditBalance)) {
    throw new Error(
      `Invalid credit balances JSON ${path} : expected an array of API Platform or Daybreak balance readings`,
    );
  }
  return value;
}

export function isTimingSample(value: unknown): value is TimingSample {
  if (!record(value)) return false;
  const { id, kind, observedAt, date, outputTokens, durationMs, timeToFirstTokenMs } = value;
  return (
    typeof id === "string" &&
    /^[a-f0-9]{64}$/.test(id) &&
    (kind === "assistant-message" || kind === "turn") &&
    typeof observedAt === "string" &&
    observationTime(observedAt) === observedAt &&
    typeof date === "string" &&
    date.length === 10 &&
    observationTime(date) !== undefined &&
    typeof outputTokens === "number" &&
    Number.isSafeInteger(outputTokens) &&
    outputTokens > 0 &&
    typeof durationMs === "number" &&
    Number.isSafeInteger(durationMs) &&
    durationMs > 0 &&
    (timeToFirstTokenMs === undefined ||
      (kind === "turn" &&
        typeof timeToFirstTokenMs === "number" &&
        Number.isSafeInteger(timeToFirstTokenMs) &&
        timeToFirstTokenMs >= 0 &&
        timeToFirstTokenMs <= durationMs))
  );
}

export function mergeTimingSamples(
  samples: TimingSample[],
  from: string | null,
  to: string | null,
): TimingSample[] | undefined {
  const unique = new Map<string, TimingSample>();
  for (const sample of samples) {
    if (clampDate(sample.date, from, to) && !unique.has(sample.id)) unique.set(sample.id, sample);
  }
  return unique.size
    ? [...unique.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    : undefined;
}
