// Work-unit based progress reporting with cooperative yielding and cancellation.
//
// Figma runs plugin code on the editor's main thread: while we build layers nothing else runs,
// including delivery of our postMessage calls to the UI. We therefore yield to the event loop
// on a time budget (not every N rows), so the UI repaints regularly however heavy a row is.

export class CancelledError extends Error {
  constructor() {
    super('Cancelled by user');
    this.name = 'CancelledError';
  }
}

export interface ProgressSnapshot {
  phase: string;
  detail: string;
  done: number;
  total: number;
  /** 0..100, or null while the amount of work is unknown */
  pct: number | null;
  nodes: number;
}

const yieldEveryMs = () => {
  const o = (globalThis as { __VP_YIELD_MS?: number }).__VP_YIELD_MS;
  return typeof o === 'number' ? o : 80;
};

export class Progress {
  cancelled = false;
  private phase = '';
  private detail = '';
  private done = 0;
  private total = 0;
  private lastYield = Date.now();
  /** part of the overall bar the current step fills, in percent; null = the whole bar */
  private span: [number, number] | null = null;

  constructor(
    private readonly emitFn: (s: ProgressSnapshot) => void,
    private readonly nodeCount: () => number,
    private readonly yieldMs?: number,
  ) {}

  /** Let the next steps fill `from`..`to` percent of the bar (a run made of several steps). */
  setSpan(from: number, to: number, total: number): void {
    this.span = [from, to];
    this.setTotal(total);
  }

  /** Switch to determinate mode with `total` work units (0 = unknown / indeterminate). */
  setTotal(total: number): void {
    this.total = Math.max(0, total);
    this.done = 0;
  }

  /** Start a named step. Always emits and yields so the UI shows it immediately. */
  async phaseStart(phase: string, detail = ''): Promise<void> {
    this.phase = phase;
    this.detail = detail;
    this.emit();
    await this.yieldNow();
  }

  /** Record finished work; emits and yields only when the time budget is used up. */
  async step(units = 1, detail?: string): Promise<void> {
    this.done += units;
    if (detail !== undefined) this.detail = detail;
    await this.maybeYield();
  }

  async maybeYield(): Promise<void> {
    if (this.cancelled) throw new CancelledError();
    const forced = (globalThis as { __VP_YIELD_MS?: number }).__VP_YIELD_MS;
    const budget = typeof forced === 'number' ? forced : this.yieldMs ?? yieldEveryMs();
    if (Date.now() - this.lastYield >= budget) {
      this.emit();
      await this.yieldNow();
    }
  }

  get currentPhase(): string {
    return this.phase;
  }

  snapshot(): ProgressSnapshot {
    let pct: number | null;
    if (this.span) {
      const [a, b] = this.span;
      pct = a + (this.total > 0 ? Math.min(1, this.done / this.total) : 0) * (b - a);
    } else {
      pct = this.total > 0 ? Math.min(100, (this.done / this.total) * 100) : null;
    }
    return { phase: this.phase, detail: this.detail, done: Math.min(this.done, this.total), total: this.total, pct, nodes: this.nodeCount() };
  }

  emit(): void {
    this.emitFn(this.snapshot());
  }

  private async yieldNow(): Promise<void> {
    // A short real delay, not 0 ms, so Figma gets a chance to deliver messages and repaint.
    await new Promise<void>((r) => setTimeout(r, 4));
    this.lastYield = Date.now();
    if (this.cancelled) throw new CancelledError();
  }
}

/** Rejects if `p` has not settled after `ms`, so one slow network call cannot freeze the run. */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)} s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
