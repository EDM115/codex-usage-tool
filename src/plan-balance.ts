import type { UsageTheme, WhamAnalytics, WhamPlanLimitBalanceHistory } from "./types";
import type { UsageTrendMode } from "./report-runtime";
import { escapeHtml } from "./util";

export function planBalanceSources(analytics?: WhamAnalytics) {
  const accounts = analytics?.accounts?.length ? analytics.accounts : analytics ? [analytics] : [];
  return accounts.flatMap((account, index) =>
    (account.planLimitBalanceHistory ?? []).filter((history) => history.points.length).map((history) => {
      const multiple = accounts.length > 1;
      const window = history.windowMinutes === 300 ? "5-hour" : "Weekly";
      return {
        history,
        name: "plan-balance-" + (history.windowMinutes === 300 ? "5h" : "weekly") + (multiple ? `-account-${index + 1}` : ""),
        title: window + " allowance" + (multiple ? " · " + (account.accountLabel || `Account ${index + 1}`) : ""),
      };
    }),
  );
}

type BalanceSource = ReturnType<typeof planBalanceSources>[number];

export function samplePlanBalance(history: WhamPlanLimitBalanceHistory, from: string, to: string, mode: UsageTrendMode = "daily") {
  const points = history.points.map((point) => ({
    time: Date.parse(point.observedAt),
    reset: point.estimatedResetAt ? Date.parse(point.estimatedResetAt) : NaN,
    plan: point.planType,
    remaining: point.remainingBasisPoints / 100,
  })).sort((a, b) => a.time - b.time);
  if (!points.length) return null;
  const through = history.dataAsOf ? Date.parse(history.dataAsOf) : points.at(-1)!.time;
  const captured = history.capturedAt ? Date.parse(history.capturedAt) : through;
  const start = from ? Date.parse(from + "T00:00:00Z") : points[0].time;
  const end = to ? Date.parse(to + "T23:59:59.999Z") : Math.max(captured, through);
  if (start > end) return null;
  const first = Math.max(start, points[0].time);
  const last = Math.min(end, through);

  // Only a scheduled reset can supply an estimated 100% reading between observations
  const inferredResets: Array<{ time: number; before: number; after: number }> = [];
  const resets = points.map((point, index) => {
    const next = points[index + 1];
    if (!next || next.plan !== point.plan || next.time > through) return null;
    if (point.reset > point.time && point.reset <= next.time && next.reset - point.reset > 60_000)
      return point.reset;
    // Ignore sub-percentage-point corrections and mark the first higher reading, the actual reset time is unknown
    if (next.time >= start && next.time <= last && next.remaining - point.remaining >= 1)
      inferredResets.push({ time: next.time, before: point.remaining, after: next.remaining });
    return null;
  });
  let index = 0;
  function balanceAt(time: number) {
    if (time < first || time > last)
      return { time, value: null, pending: time >= first && time > through && time <= captured, since: null, restored: false };
    while (index + 1 < points.length && points[index + 1].time <= time) index++;
    const point = points[index];
    const reset = resets[index];
    const restored = reset !== null && reset <= time;
    const remaining = restored ? 100 : point.remaining;
    return {
      time,
      value: mode === "cumulative" ? 100 - remaining : remaining,
      pending: false,
      since: restored ? reset : point.time,
      restored,
    };
  }
  const times: number[] = [];
  if (mode === "weekly") {
    // Balances are snapshots, take the close of each UTC week including the final partial week
    const sunday = new Date(start);
    sunday.setUTCDate(sunday.getUTCDate() + (7 - sunday.getUTCDay()) % 7);
    sunday.setUTCHours(23, 59, 59, 999);
    for (let t = sunday.getTime(); t < end; t += 7 * 86400000) times.push(t);
    times.push(end);
  } else if (start === end) times.push(start);
  else {
    // Keep the desktop's 64 samples for short ranges, then grow to two samples per day within the plot's pixel budget
    const count = Math.max(64, Math.min(410, Math.ceil((end - start) / 43_200_000) + 1));
    for (let i = 0; i < count; i++) times.push(start + (end - start) * i / (count - 1));
  }
  // Keep the closing reading of a partial week, or a very short history within a much longer selection
  if (first <= last) {
    const closingSlot = times.findIndex((time) => time >= last);
    if (mode === "weekly" || !times.some((time) => time >= first && time <= last)) times[closingSlot] = last;
  }
  const bars = times.map(balanceAt);
  const current = captured >= start && captured <= end && history.currentRemainingBasisPoints !== undefined && mode !== "weekly";
  const balance = current ? history.currentRemainingBasisPoints! / 100 : null;
  const value = balance === null ? balanceAt(last).value : mode === "cumulative" ? 100 - balance : balance;
  return {
    bars, start, end, through: last, captured, value, current, mode, inferredResets,
    resets: resets.filter((time): time is number => time !== null && time >= start && time <= last),
  };
}

type BalanceSeries = NonNullable<ReturnType<typeof samplePlanBalance>>;

export function renderPlanBalanceSvg(
  source: BalanceSource,
  series: BalanceSeries,
  theme: UsageTheme,
  options: { interactive?: boolean; style?: "bar" | "area"; compact?: boolean; selectedIndex?: number } = {},
) {
  const { interactive, compact, style = "bar" } = options;
  const { colors } = theme;
  const { bars, start, end, through, captured, resets, inferredResets } = series;
  const crossesYear = new Date(start).getUTCFullYear() !== new Date(end).getUTCFullYear();
  const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: crossesYear ? "numeric" : undefined, timeZone: "UTC" });
  const range = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).formatRange(start, end);
  const hour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const stamp = (time: number) => date.format(time) + ", " + hour.format(time) + " UTC";
  const tick = (time: number) => end - start < 86400000 * 2 ? date.format(time) + " " + hour.format(time) : date.format(time);
  const percent = (value: number) => Math.round(value * 10) / 10 + "%";
  const width = compact ? 360 : 900, left = compact ? 4 : 20, right = width - (compact ? 42 : 60), top = compact ? 115 : 104, bottom = 258;
  const height = compact && inferredResets.length ? 333 : 314;
  const step = (right - left) / bars.length;
  const barWidth = Math.min(44, step * 0.84);
  const y = (value: number) => bottom - value * (bottom - top) / 100;
  const id = "observation-" + source.name;
  const label = escapeHtml(source.title);
  const metric = series.mode === "cumulative" ? " used" : " remaining";
  const selected = options.selectedIndex !== undefined ? bars[options.selectedIndex] : undefined;
  const focused = selected?.value != null;
  const reading = selected?.value ?? series.value;
  const summary = reading === null ? "No balance history" : percent(reading) + metric;
  const detail = focused ? stamp(selected.time) : series.value === null ? "No readings for the selected dates" : (series.current ? "At capture · " : "") + "History through " + stamp(through);
  const grid = [0, 50, 100].map((value) =>
    `<line x1="${left}" y1="${y(value)}" x2="${right}" y2="${y(value)}" stroke="${colors.line}"/><text x="${right + 10}" y="${y(value) + 4}">${value}%</text>`,
  ).join("");
  const xAt = (time: number) => left + (right - left) * (time - start) / Math.max(1, end - start);
  const pendingX = xAt(Math.max(start, through));
  const pendingEnd = xAt(Math.min(end, captured));
  const pending = series.mode === "weekly" || pendingEnd <= pendingX ? "" : `<defs><pattern id="${id}-pending" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M0 8L8 0" stroke="${colors.muted}" stroke-opacity=".35"/></pattern></defs><rect x="${pendingX}" y="${top}" width="${pendingEnd - pendingX}" height="${bottom - top}" fill="url(#${id}-pending)"/>`;
  const events = [
    ...resets.map((time) => ({ time, inferred: false, note: "Estimated reset " + stamp(time) })),
    ...inferredResets.map(({ time, before, after }) => ({
      time, inferred: true, note: "Global reset (inferred) · " + percent(before) + " → " + percent(after) + " remaining by " + stamp(time),
    })),
  ].sort((a, b) => a.time - b.time);
  const notesBySlot = new Map<number, string[]>();
  const markerPositions: number[][] = [[], []];
  let slot = 0;
  const lines = events.map(({ time, inferred, note }) => {
    while (slot < bars.length - 1 && bars[slot].time < time) slot++;
    const notes = notesBySlot.get(slot) ?? [];
    notes.push(note);
    notesBySlot.set(slot, notes);
    const bucketStart = slot ? bars[slot - 1].time : start;
    const fraction = series.mode === "weekly" ? (time - bucketStart) / Math.max(1, bars[slot].time - bucketStart) : 0;
    const x = left + (slot + fraction) * step;
    markerPositions[inferred ? 1 : 0].push(x);
    return `<line x1="${x}" x2="${x}" y1="${top - 10}" y2="${bottom}" stroke="${colors.muted}" stroke-dasharray="${inferred ? "1 3" : "3 3"}" pointer-events="none"/>`;
  }).join("");
  // Group crowded labels independently for each reset type, keeping each event in its own tooltip
  const resetLabels = markerPositions.map((positions, row) => {
    const groups: { first: number; last: number; count: number }[] = [];
    const halfWidth = row ? 50 : 34;
    for (const x of positions) {
      const previous = groups.at(-1);
      if (previous && x - previous.last < 2 * halfWidth) {
        previous.last = x;
        previous.count++;
      } else groups.push({ first: x, last: x, count: 1 });
    }
    return groups.map(({ first, last, count }) => {
      const label = (row ? "Global reset" : "Reset") + (count > 1 ? " ×" + count : "");
      const inset = count > 1 ? halfWidth : row ? 36 : 17;
      const x = Math.max(left + inset, Math.min(right - inset, (first + last) / 2));
      return `<text x="${x}" y="${top - 16 - row * 15}" text-anchor="middle">${label}</text>`;
    }).join("");
  }).join("");
  const firstBar = bars.findIndex((bar) => bar.value !== null);
  const areaLeft = left + firstBar * step;
  const path = bars.flatMap((bar, i) => bar.value === null ? [] : [
    (i === firstBar ? "M" + areaLeft + " " : "V") + y(bar.value) + "H" + (left + (i + 1) * step),
  ]).join("");
  const area = style === "area" && path ? `<path d="${path}V${bottom}H${areaLeft}Z" fill="${colors.accent}" fill-opacity=".22"/><path d="${path}" fill="none" stroke="${colors.accent}" stroke-width="2"/>` : "";
  const columns = bars.map((bar, i) => {
    const x = left + i * step;
    const value = bar.value !== null ? percent(bar.value) + metric : bar.pending ? "Pending" : "No data";
    const caption = stamp(bar.time);
    const notes = [caption, value];
    if (bar.since !== null) notes.push((bar.restored ? "Estimated full allowance at reset " : "Last observed ") + stamp(bar.since));
    notes.push(...(notesBySlot.get(i) ?? []));
    const tip = escapeHtml(notes.join("\n"));
    const column = bar.value === null || style === "area" ? "" : `<rect x="${x + (step - barWidth) / 2}" y="${y(bar.value)}" width="${barWidth}" height="${bottom - y(bar.value)}" rx="2" fill="${colors.accent}"/>`;
    const highlight = focused && bar === selected
      ? `<rect x="${x}" y="${top}" width="${step}" height="${bottom - top}" fill="${colors.accent}" fill-opacity=".12"/><circle cx="${x + step / 2}" cy="${y(selected.value)}" r="4" fill="${colors.accent}" stroke="${colors.panel}" stroke-width="1.5"/>`
      : "";
    const target = interactive ? `<rect class="hit" x="${x}" y="${top}" width="${step}" height="${bottom - top}" data-tip="${tip}" data-value="${value}" data-caption="${caption}"${bar.value !== null ? ` data-bar-index="${i}"` : ""}/>` : "";
    return `<g class="balance-bar"${focused && bar !== selected ? ' opacity=".5"' : ""}>${interactive ? "" : `<title>${tip}</title>`}${column}${highlight}${target}</g>`;
  }).join("");
  const ticks = series.mode === "weekly" ? bars.map((bar, i) => i % Math.ceil(bars.length / (compact ? 4 : 10)) === 0
    ? `<text x="${left + (i + 0.5) * step}" text-anchor="middle">${date.format(bar.time)}</text>` : "").join("") :
    start === end ? `<text x="${(left + right) / 2}" text-anchor="middle">${tick(start)}</text>` :
    `<text x="${left}">${tick(start)}</text><text x="${(left + right) / 2}" text-anchor="middle">${tick((start + end) / 2)}</text><text x="${right}" text-anchor="end">${tick(end)}</text>`;
  const legend = inferredResets.length ? `<text x="${compact ? left : right}" y="${compact ? 324 : 304}" text-anchor="${compact ? "start" : "end"}">Global resets are inferred from balance increases</text>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" id="${id}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}, ${summary}, ${range}"${interactive ? ' tabindex="0" aria-describedby="chartKeyboardHint"' : ""}>
<rect width="100%" height="100%" fill="${colors.panel}"/>
<g font-family="${escapeHtml(theme.fonts.ui)}" font-size="12" fill="${colors.muted}">
<text x="${left}" y="31" font-size="24" font-weight="600" fill="${colors.text}" data-balance-value="">${summary}</text>
<text x="${left}" y="52" data-balance-caption="">${detail}</text>
<text x="${compact ? left : right}" y="${compact ? 68 : 30}" text-anchor="${compact ? "start" : "end"}" font-size="${compact ? 12 : 14}" font-weight="600" fill="${colors.text}">${label}</text>
${grid}${pending}${area}${columns}${lines}${resetLabels}<g transform="translate(0 280)">${ticks}</g>
<text x="${left}" y="304">Selected dates · ${range}</text>${legend}</g></svg>`;
}

export function planBalanceRuntimeSource() {
  return [planBalanceSources, samplePlanBalance, renderPlanBalanceSvg].map((fn) => fn.toString()).join("\n");
}
