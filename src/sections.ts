export const REPORT_SECTIONS = [
  "summary",
  "intensity",
  "trend",
  "speed",
  "credits",
  "platform",
  "turn-timing",
  "tools-local",
  "context",
  "delegation",
  "headroom",
  "activity",
  "roi",
  "models",
  "surfaces",
  "cloud",
  "skills",
  "tool-plugins",
  "tool-skills",
  "thinking",
  "mode",
  "cyber",
  "token",
  "input",
  "output",
  "details",
  "feature",
  "history-model",
  "history-surface",
  "turn",
  "chats",
  "plan-balance",
  "limits-feature",
  "limits-model",
  "limits-surface",
  "limits-turn",
  "messages-model",
  "messages-surface",
] as const;

export type ReportSection = (typeof REPORT_SECTIONS)[number];

export const LOCAL_AUDIT_REPORT_SECTIONS = [
  ["turn-timing", "turn"],
  ["tools-local", "tool"],
  ["context", "context"],
  ["delegation", "delegation"],
  ["headroom", "headroom"],
  ["activity", "activity"],
] as const satisfies readonly [ReportSection, import("./local-audit-report").LocalAuditSection][];

const sectionNames = new Set<string>(REPORT_SECTIONS);
const sectionGroups: Record<string, readonly ReportSection[]> = {
  skills: ["skills", "tool-plugins", "tool-skills"],
  models: ["models", "history-model", "turn-timing"],
  surfaces: ["surfaces", "history-surface"],
  "usage-history": ["feature", "history-model", "history-surface", "turn"],
  breakdown: [
    "models",
    "surfaces",
    "skills",
    "thinking",
    "mode",
    "cyber",
    "token",
    "input",
    "output",
    "turn-timing",
  ],
  "tool-activity": ["tool-plugins", "tool-skills", "tools-local"],
  "plan-usage": [
    "plan-balance",
    "limits-feature",
    "limits-model",
    "limits-surface",
    "limits-turn",
    "context",
    "headroom",
    "credits",
  ],
  messages: ["messages-model", "messages-surface"],
  heatmap: ["intensity", "activity"],
};
export const REPORT_SECTION_NAMES = [
  ...new Set([...REPORT_SECTIONS, ...Object.keys(sectionGroups)]),
];

export function parseSections(value: string): ReportSection[] {
  const parts = value.split(",").map((part) => part.trim());

  if (parts.some((part) => !part || part === "-all")) {
    throw new Error(
      "--sections requires section names separated by commas, use all or all,-name for exclusions",
    );
  }

  const selected = new Set<ReportSection>(parts[0].startsWith("-") ? REPORT_SECTIONS : []);

  for (const part of parts) {
    if (part === "all") {
      REPORT_SECTIONS.forEach((section) => selected.add(section));
      continue;
    }

    const excluded = part.startsWith("-");
    const name = excluded ? part.slice(1) : part;
    const members = Object.hasOwn(sectionGroups, name)
      ? sectionGroups[name]
      : sectionNames.has(name)
        ? [name as ReportSection]
        : undefined;
    if (!members) {
      throw new Error(
        `Unknown report section ${name}, valid sections : ${REPORT_SECTION_NAMES.join(", ")}`,
      );
    }

    for (const section of members) {
      if (excluded) selected.delete(section);
      else selected.add(section);
    }
    if (name === "turn-timing" && !excluded) selected.add("models");
  }

  return REPORT_SECTIONS.filter((section) => selected.has(section));
}
