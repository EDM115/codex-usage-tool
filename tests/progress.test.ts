import { expect, test } from "bun:test";

import { CliProgress } from "../src/progress";

test("renders item progress within the weighted current stage", () => {
  const writes: string[] = [];
  const originalWrite = process.stderr.write;
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  process.stderr.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk));

    return true;
  }) as typeof process.stderr.write;
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });

  try {
    const progress = new CliProgress({ silent: true });
    progress.setSteps([{ weight: 2 }, { weight: 8 }, { weight: 1 }]);
    progress.step("Completed setup");

    progress.statusProgress("Processing source 1/4", 1, 4);
    expect(lastRenderedPercent(writes)).toBe(36);

    progress.statusProgress("Processing source 4/4", 4, 4);
    expect(lastRenderedPercent(writes)).toBe(91);
  } finally {
    process.stderr.write = originalWrite;
    restoreStderrProperty("isTTY", originalIsTTY);
  }
});

test("keeps a long status update within one terminal row", () => {
  const writes: string[] = [];
  const originalWrite = process.stderr.write;
  const originalColumns = Object.getOwnPropertyDescriptor(process.stderr, "columns");
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  process.stderr.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk));

    return true;
  }) as typeof process.stderr.write;
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });
  Object.defineProperty(process.stderr, "columns", { configurable: true, value: 48 });

  try {
    const progress = new CliProgress({ silent: false });
    progress.status("Processing source 687/862 : rollout-2026-09-05T17-16-54-01a04224.jsonl");

    expect(writes.find((write) => write.startsWith("Processing source"))).toBe(
      "Processing source 687/862 : rollout-2026-09-05…\n",
    );
  } finally {
    process.stderr.write = originalWrite;
    restoreStderrProperty("isTTY", originalIsTTY);
    restoreStderrProperty("columns", originalColumns);
  }
});

test("clears an interrupted terminal display and ignores late progress updates", () => {
  const writes: string[] = [];
  const originalWrite = process.stderr.write;
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  process.stderr.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk));

    return true;
  }) as typeof process.stderr.write;
  Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: true });

  try {
    const progress = new CliProgress({ silent: false });
    progress.status("Waiting for API data");
    progress.stop();
    expect(writes.join("")).toEndWith("\r\x1b[K\x1b[1A\r\x1b[K");

    const stoppedOutput = writes.join("");
    progress.statusProgress("Late API request", 1, 1);
    progress.step("Late API result");
    expect(writes.join("")).toBe(stoppedOutput);
  } finally {
    process.stderr.write = originalWrite;
    restoreStderrProperty("isTTY", originalIsTTY);
  }
});

function restoreStderrProperty(
  property: "isTTY" | "columns",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) Object.defineProperty(process.stderr, property, descriptor);
  else Reflect.deleteProperty(process.stderr, property);
}

function lastRenderedPercent(writes: string[]): number {
  const matches = [...writes.join("").matchAll(/\]\s+(\d+)%/g)];

  return Number(matches.at(-1)?.[1]);
}
