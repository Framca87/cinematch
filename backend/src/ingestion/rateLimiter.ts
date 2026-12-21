export type SourceName = 'tmdb' | 'imdb' | 'justwatch' | 'letterboxd';

interface SourceState {
  lastRequestAt: number;
  consecutiveFailures: number;
  circuitOpenUntil: number;
}

export class SourceGuard {
  private state = new Map<SourceName, SourceState>();

  constructor(
    private minIntervalMs: Record<SourceName, number> = {
      tmdb: 260,
      imdb: 1500,
      justwatch: 1500,
      letterboxd: 1200,
    },
    private failureThreshold = 3,
    private cooldownMs = 5 * 60 * 1000
  ) {}

  private getState(source: SourceName): SourceState {
    let s = this.state.get(source);
    if (!s) {
      s = { lastRequestAt: 0, consecutiveFailures: 0, circuitOpenUntil: 0 };
      this.state.set(source, s);
    }
    return s;
  }

  canRequest(source: SourceName): boolean {
    const s = this.getState(source);
    return Date.now() >= s.circuitOpenUntil;
  }

  async waitSlot(source: SourceName): Promise<boolean> {
    const s = this.getState(source);
    if (Date.now() < s.circuitOpenUntil) {
      return false;
    }
    const minInterval = this.minIntervalMs[source] ?? 500;
    const elapsed = Date.now() - s.lastRequestAt;
    if (elapsed < minInterval) {
      await new Promise((resolve) => setTimeout(resolve, minInterval - elapsed));
    }
    s.lastRequestAt = Date.now();
    return true;
  }

  recordSuccess(source: SourceName): void {
    const s = this.getState(source);
    s.consecutiveFailures = 0;
    s.circuitOpenUntil = 0;
  }

  recordFailure(source: SourceName, statusCode?: number): void {
    const s = this.getState(source);
    s.consecutiveFailures += 1;
    // Ante 429 o 403/503 abrimos el circuito antes para evitar bloqueos
    if (statusCode === 429 || statusCode === 403 || s.consecutiveFailures >= this.failureThreshold) {
      const multiplier = statusCode === 429 ? 2 : 1;
      s.circuitOpenUntil = Date.now() + this.cooldownMs * multiplier;
    }
  }

  getCircuitStatus(source: SourceName): { open: boolean; openUntil: string | null; failures: number } {
    const s = this.getState(source);
    const open = Date.now() < s.circuitOpenUntil;
    return {
      open,
      openUntil: open ? new Date(s.circuitOpenUntil).toISOString() : null,
      failures: s.consecutiveFailures,
    };
  }
}

export const defaultSourceGuard = new SourceGuard();
