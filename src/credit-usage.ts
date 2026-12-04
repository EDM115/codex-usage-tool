import { createHash } from "node:crypto";

import type { WhamCreditUsageEvent } from "./types";

function validCreditUsage(date: unknown, surface: unknown, amount: unknown): boolean {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === date &&
    typeof surface === "string" &&
    surface.trim().length > 0 &&
    typeof amount === "number" &&
    Number.isFinite(amount)
  );
}

export function isCreditUsageEvent(value: unknown): value is WhamCreditUsageEvent {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<WhamCreditUsageEvent>;
  return (
    typeof row.fingerprint === "string" &&
    /^[a-f0-9]{64}$/.test(row.fingerprint) &&
    validCreditUsage(row.date, row.productSurface, row.creditAmount)
  );
}

export function normalizeCreditUsageEvents(value: unknown): WhamCreditUsageEvent[] | undefined {
  if (Array.isArray(value)) return mergeCreditUsageEvents([value.filter(isCreditUsageEvent)]);
  if (!value || typeof value !== "object" || !("data" in value) || !Array.isArray(value.data))
    return;
  const rows = value.data.flatMap((row): WhamCreditUsageEvent[] => {
    if (
      !row ||
      typeof row.usage_id !== "string" ||
      !row.usage_id.trim() ||
      !validCreditUsage(row.date, row.product_surface, row.credit_amount)
    )
      return [];
    return [
      {
        fingerprint: createHash("sha256").update(row.usage_id).digest("hex"),
        date: row.date,
        productSurface: row.product_surface.trim(),
        creditAmount: row.credit_amount,
      },
    ];
  });
  return mergeCreditUsageEvents([rows]);
}

export function mergeCreditUsageEvents(
  snapshots: readonly (readonly WhamCreditUsageEvent[] | undefined)[],
): WhamCreditUsageEvent[] | undefined {
  const byId = new Map<string, WhamCreditUsageEvent>();
  let observed = false;
  for (const events of snapshots) {
    if (!events) continue;
    observed = true;
    for (const { fingerprint, date, productSurface, creditAmount } of events) {
      if (!byId.has(fingerprint))
        byId.set(fingerprint, { fingerprint, date, productSurface, creditAmount });
    }
  }
  if (observed)
    return [...byId.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.fingerprint.localeCompare(b.fingerprint),
    );
}
