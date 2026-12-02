import type { AuditFact } from "./local-audit";
import { auditMs, auditPercent, auditTimingCell, buildToolAudit } from "./local-audit-report";

type ActivityPoint = {
  date: string;
  values: Record<string, number>;
  details?: Record<string, string>;
};

export function buildLocalToolActivity(facts: AuditFact[], from: string, to: string) {
  const allTools = facts.filter((fact) => fact.kind === "tool");
  const withinRange = ({ date }: AuditFact) => (!from || date >= from) && (!to || date <= to);
  const tools = allTools.filter(withinRange);
  const turns = facts.filter((fact) => fact.kind === "turn").filter(withinRange);
  const summary = buildToolAudit(tools, turns, allTools);
  const visible = new Set(summary.rows.slice(0, 9).map(({ tool }) => tool));
  const byDay = new Map<string, typeof tools>();
  for (const fact of tools) {
    const day = byDay.get(fact.date) ?? [];
    day.push(visible.has(fact.tool) ? fact : { ...fact, tool: "Other tools" });
    byDay.set(fact.date, day);
  }
  const points: ActivityPoint[] = [...byDay]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([date, calls]) => {
      const rows = buildToolAudit(calls, [], []).rows;
      return {
        date,
        values: Object.fromEntries(rows.map(({ tool, total }) => [tool, total])),
        details: Object.fromEntries(
          rows.map(({ tool, outcomes, failureRate, duration, total }) => [
            tool,
            `${date}\n${tool} · ${total.toLocaleString()} calls\n${outcomes.success.toLocaleString()} succeeded, ${outcomes.failure.toLocaleString()} failed, ${outcomes.unknown.toLocaleString()} unknown\nFailure rate among known outcomes · ${auditPercent(failureRate)}\nWait p50 / p90 (timed / recorded) · ${auditTimingCell(duration, total)}`,
          ]),
        ),
      };
    });
  const recorded =
    summary.toolTurns > 0
      ? `${summary.measuredTurns.toLocaleString()}/${summary.toolTurns.toLocaleString()} terminal turns with recorded calls`
      : "";
  const caption =
    summary.busyShare !== null
      ? `Recorded tool spans occupied ${auditPercent(summary.busyShare)} of wall time across ${recorded} (${auditMs(summary.busyMs)} / ${auditMs(summary.wallMs)}), overlapping spans count once`
      : recorded
        ? `Tool time coverage · ${recorded}`
        : "";
  return { points, caption };
}
