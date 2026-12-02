export type ProgressState = "success" | "failure" | "neutral";

export type ProgressStep = {
  weight: number;
};

export type ProgressSink = {
  setSteps(steps: ProgressStep[]): void;
  step(message: string, state?: ProgressState): void;
  status(message: string): void;
  statusProgress(
    message: string,
    completed: number,
    total: number,
    options?: { log?: boolean },
  ): void;
  statusDone(message: string, state?: ProgressState): void;
  finish(): void;
};

export class CliProgress implements ProgressSink {
  private steps: ProgressStep[] = [{ weight: 1 }];
  private totalWeight = 1;
  private completedWeight = 0;
  private currentStep = 0;
  private stageProgress = 0;
  private statusLine = "";
  private lastLoggedStatus = "";
  private renderedLines = 0;
  private stopped = false;
  private readonly interactive = process.stderr.isTTY === true;

  constructor(private readonly options: { silent: boolean }) {}

  setSteps(steps: ProgressStep[]): void {
    this.steps = steps.length > 0 ? steps.map(normalizeStep) : [{ weight: 1 }];
    this.totalWeight = this.steps.reduce((sum, step) => sum + step.weight, 0);
    this.completedWeight = 0;
    this.currentStep = 0;
    this.stageProgress = 0;
    this.render();
  }

  step(message: string, state: ProgressState = "success"): void {
    if (this.stopped) return;

    this.statusLine = "";
    this.stageProgress = 0;
    this.completedWeight = Math.min(
      this.totalWeight,
      this.completedWeight + (this.steps[this.currentStep]?.weight ?? 0),
    );
    this.currentStep += 1;

    if (!this.options.silent) {
      this.writeMarkedLine(message, state);
    }

    this.render();
  }

  statusProgress(
    message: string,
    completed: number,
    total: number,
    options?: { log?: boolean },
  ): void {
    if (this.stopped) return;
    if (
      !this.interactive &&
      !this.options.silent &&
      options?.log &&
      this.lastLoggedStatus !== message
    ) {
      process.stderr.write(`${message}\n`);
      this.lastLoggedStatus = message;
    }

    this.statusLine = message;
    this.stageProgress = total > 0 ? Math.max(0, Math.min(1, completed / total)) : 0;
    this.render();
  }

  status(message: string): void {
    if (this.options.silent || !this.interactive || this.stopped) {
      return;
    }

    this.statusLine = message;
    this.render();
  }

  statusDone(message: string, state: ProgressState = "success"): void {
    this.step(message, state);
  }

  finish(): void {
    if (this.stopped) return;

    this.stop();
    process.stderr.write(`${this.progressBar()}\n`);
  }

  stop(): void {
    this.clearRendered();
    this.stopped = true;
  }

  private writeMarkedLine(message: string, state: ProgressState): void {
    this.clearRendered();
    process.stderr.write(`${markFor(state)} ${message}\n`);
  }

  private render(): void {
    if (!this.interactive || this.stopped) return;

    this.clearRendered();
    if (!this.options.silent && this.statusLine) {
      process.stderr.write(`${fitTerminalRow(this.statusLine, process.stderr.columns)}\n`);
    }

    process.stderr.write(this.progressBar());
    this.renderedLines = !this.options.silent && this.statusLine ? 2 : 1;
  }

  private progressBar(): string {
    const currentWeight = this.steps[this.currentStep]?.weight ?? 0;
    const completed = Math.min(
      this.totalWeight,
      this.completedWeight + currentWeight * this.stageProgress,
    );
    const fraction = completed / (this.totalWeight || 1);
    const percent = `${Math.round(fraction * 100)}%`;
    const columns = this.interactive ? process.stderr.columns : undefined;
    const width = columns ? Math.min(24, columns - 8) : 24;
    if (width < 1) return fitTerminalRow(percent, columns);

    const filled = Math.round(fraction * width);
    return `[${"▰".repeat(filled)}${"▱".repeat(width - filled)}] ${percent.padStart(4, " ")}`;
  }

  private clearRendered(): void {
    if (this.renderedLines === 0) {
      return;
    }

    for (let index = 0; index < this.renderedLines; index += 1) {
      process.stderr.write("\r\x1b[K");

      if (index < this.renderedLines - 1) {
        process.stderr.write("\x1b[1A");
      }
    }

    this.renderedLines = 0;
  }
}

function fitTerminalRow(message: string, columns: number | undefined): string {
  if (!columns || !Number.isFinite(columns)) {
    return message;
  }

  const available = Math.max(0, Math.floor(columns) - 1);
  const characters = [...message];

  if (characters.length <= available) {
    return message;
  }

  return available > 0 ? `${characters.slice(0, available - 1).join("")}…` : "";
}

function normalizeStep(step: ProgressStep): ProgressStep {
  return { weight: Math.max(0, Number.isFinite(step.weight) ? step.weight : 0) };
}

function markFor(state: ProgressState): string {
  if (state === "failure") {
    return "✗";
  }

  if (state === "neutral") {
    return "•";
  }

  return "✓";
}

export const noopProgress: ProgressSink = {
  setSteps() {},
  step() {},
  status() {},
  statusProgress() {},
  statusDone() {},
  finish() {},
};

export type ApiProgressUpdate = (completed: number, total: number, active: string[]) => void;

export class AccountApiProgress {
  private readonly groups = new Map<
    string,
    { completed: number; total: number; active: string[] }
  >();
  private visible = false;

  constructor(private readonly progress: ProgressSink) {}

  update(group: string): ApiProgressUpdate {
    return (completed, total, active) => {
      this.groups.set(group, { completed, total, active });
      if (this.visible) this.render();
    };
  }

  show(): void {
    this.visible = true;
    this.render();
  }

  private render(): void {
    const groups = [...this.groups.values()];
    const completed = groups.reduce((sum, group) => sum + group.completed, 0);
    const total = groups.reduce((sum, group) => sum + group.total, 0);
    if (!total) return;
    const active = groups.flatMap((group) => group.active);
    this.progress.statusProgress(
      `Fetching account APIs [${completed}/${total}]${active.length ? ` : ${active.join(", ")}` : ""}`,
      completed,
      total,
      { log: true },
    );
  }
}
