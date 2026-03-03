/**
 * Token Bucket Rate Limiter
 *
 * Implements a token bucket algorithm for rate limiting API requests.
 * Supports both per-second and per-minute limits.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly maxTokens: number;
  private readonly refillRate: number; // tokens per millisecond
  private callsLastMinute: number[] = []; // timestamps of calls in last minute

  constructor(
    private readonly name: string,
    private readonly perSecond: number,
    private readonly perMinute: number,
  ) {
    // Use the more restrictive limit
    this.maxTokens = Math.min(perSecond, perMinute / 60);
    this.tokens = this.maxTokens;
    this.lastRefill = Date.now();
    // Refill rate is tokens per millisecond
    this.refillRate = perMinute / 60000;
  }

  private trackCall(): void {
    const now = Date.now();
    this.callsLastMinute.push(now);
    // Clean up old entries (older than 1 minute)
    const oneMinuteAgo = now - 60000;
    this.callsLastMinute = this.callsLastMinute.filter((t) => t > oneMinuteAgo);
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    const tokensToAdd = elapsed * this.refillRate;

    this.tokens = Math.min(this.maxTokens, this.tokens + tokensToAdd);
    this.lastRefill = now;
  }

  async acquire(count: number = 1): Promise<void> {
    this.refill();

    if (this.tokens >= count) {
      this.tokens -= count;
      this.trackCall();
      return;
    }

    // Reserve tokens immediately (go negative) so concurrent callers
    // see the debt and calculate proper wait times
    const tokensNeeded = count - this.tokens;
    this.tokens -= count;

    const waitTimeMs = Math.ceil(tokensNeeded / this.refillRate);

    // Cap max wait to 30 seconds — if the limiter is too backlogged, just wait 30s
    const cappedWaitMs = Math.min(waitTimeMs, 30_000);

    if (waitTimeMs > 5000) {
      console.log(
        `[RateLimiter:${this.name}] Waiting ${cappedWaitMs}ms for ${tokensNeeded.toFixed(2)} tokens`,
      );
    }

    await this.delay(cappedWaitMs);
    this.refill();
    this.trackCall();
  }

  tryAcquire(count: number = 1): boolean {
    this.refill();

    if (this.tokens >= count) {
      this.tokens -= count;
      return true;
    }

    return false;
  }

  getAvailableTokens(): number {
    this.refill();
    return this.tokens;
  }

  getDetailedStatus(): {
    available: number;
    max: number;
    refillRatePerSec: number;
    timeToFullMs: number;
    callsLastSecond: number;
    callsLast5Seconds: number;
    callsLast10Seconds: number;
    callsLastMinute: number;
    limitPerSecond: number;
    limitPerMinute: number;
    recentCallTimestamps: number[];
  } {
    this.refill();
    const tokensNeeded = this.maxTokens - this.tokens;
    const timeToFullMs =
      tokensNeeded > 0 ? Math.ceil(tokensNeeded / this.refillRate) : 0;

    // Clean up old entries
    const now = Date.now();
    const oneMinuteAgo = now - 60000;
    this.callsLastMinute = this.callsLastMinute.filter((t) => t > oneMinuteAgo);

    // Calculate calls in different time windows
    const oneSecondAgo = now - 1000;
    const fiveSecondsAgo = now - 5000;
    const tenSecondsAgo = now - 10000;

    const callsLastSecond = this.callsLastMinute.filter(
      (t) => t > oneSecondAgo,
    ).length;
    const callsLast5Seconds = this.callsLastMinute.filter(
      (t) => t > fiveSecondsAgo,
    ).length;
    const callsLast10Seconds = this.callsLastMinute.filter(
      (t) => t > tenSecondsAgo,
    ).length;

    return {
      available: this.tokens,
      max: this.maxTokens,
      refillRatePerSec: this.refillRate * 1000,
      timeToFullMs,
      callsLastSecond,
      callsLast5Seconds,
      callsLast10Seconds,
      callsLastMinute: this.callsLastMinute.length,
      limitPerSecond: this.perSecond,
      limitPerMinute: this.perMinute,
      // Include recent timestamps for detailed analysis (last 10 seconds only)
      recentCallTimestamps: this.callsLastMinute.filter(
        (t) => t > tenSecondsAgo,
      ),
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Rate Limiter Manager
 *
 * Manages separate rate limiters for read and trade operations.
 */
export class RateLimiterManager {
  private readLimiter: TokenBucket;
  private tradeLimiter: TokenBucket;

  constructor(config: {
    read: { perSecond: number; perMinute: number };
    trade: { perSecond: number; perMinute: number };
  }) {
    this.readLimiter = new TokenBucket(
      "read",
      config.read.perSecond,
      config.read.perMinute,
    );
    this.tradeLimiter = new TokenBucket(
      "trade",
      config.trade.perSecond,
      config.trade.perMinute,
    );
  }

  async acquireRead(count: number = 1): Promise<void> {
    return this.readLimiter.acquire(count);
  }

  async acquireTrade(count: number = 1): Promise<void> {
    return this.tradeLimiter.acquire(count);
  }

  tryAcquireRead(count: number = 1): boolean {
    return this.readLimiter.tryAcquire(count);
  }

  tryAcquireTrade(count: number = 1): boolean {
    return this.tradeLimiter.tryAcquire(count);
  }

  getStatus(): { read: number; trade: number } {
    return {
      read: this.readLimiter.getAvailableTokens(),
      trade: this.tradeLimiter.getAvailableTokens(),
    };
  }

  getDetailedStatus() {
    return {
      read: this.readLimiter.getDetailedStatus(),
      trade: this.tradeLimiter.getDetailedStatus(),
    };
  }
}

/**
 * Trade Activity Tracker
 *
 * Tracks executed and observed trades for real-time monitoring.
 */
export class TradeActivityTracker {
  private observedTrades: number[] = []; // timestamps
  private executedTrades: number[] = [];
  private skippedTrades: number[] = [];

  trackObserved(): void {
    this.cleanup();
    this.observedTrades.push(Date.now());
  }

  trackExecuted(): void {
    this.cleanup();
    this.executedTrades.push(Date.now());
  }

  trackSkipped(): void {
    this.cleanup();
    this.skippedTrades.push(Date.now());
  }

  private cleanup(): void {
    const now = Date.now();
    const fiveMinutesAgo = now - 300000;
    this.observedTrades = this.observedTrades.filter((t) => t > fiveMinutesAgo);
    this.executedTrades = this.executedTrades.filter((t) => t > fiveMinutesAgo);
    this.skippedTrades = this.skippedTrades.filter((t) => t > fiveMinutesAgo);
  }

  getStats(): {
    observed: {
      lastSecond: number;
      last10Seconds: number;
      lastMinute: number;
      last5Minutes: number;
    };
    executed: {
      lastSecond: number;
      last10Seconds: number;
      lastMinute: number;
      last5Minutes: number;
    };
    skipped: {
      lastSecond: number;
      last10Seconds: number;
      lastMinute: number;
      last5Minutes: number;
    };
  } {
    this.cleanup();
    const now = Date.now();
    const oneSecondAgo = now - 1000;
    const tenSecondsAgo = now - 10000;
    const oneMinuteAgo = now - 60000;
    const fiveMinutesAgo = now - 300000;

    const countInWindow = (timestamps: number[], since: number) =>
      timestamps.filter((t) => t > since).length;

    return {
      observed: {
        lastSecond: countInWindow(this.observedTrades, oneSecondAgo),
        last10Seconds: countInWindow(this.observedTrades, tenSecondsAgo),
        lastMinute: countInWindow(this.observedTrades, oneMinuteAgo),
        last5Minutes: countInWindow(this.observedTrades, fiveMinutesAgo),
      },
      executed: {
        lastSecond: countInWindow(this.executedTrades, oneSecondAgo),
        last10Seconds: countInWindow(this.executedTrades, tenSecondsAgo),
        lastMinute: countInWindow(this.executedTrades, oneMinuteAgo),
        last5Minutes: countInWindow(this.executedTrades, fiveMinutesAgo),
      },
      skipped: {
        lastSecond: countInWindow(this.skippedTrades, oneSecondAgo),
        last10Seconds: countInWindow(this.skippedTrades, tenSecondsAgo),
        lastMinute: countInWindow(this.skippedTrades, oneMinuteAgo),
        last5Minutes: countInWindow(this.skippedTrades, fiveMinutesAgo),
      },
    };
  }
}

// Singleton instance
let tradeActivityTracker: TradeActivityTracker | null = null;

export function getTradeActivityTracker(): TradeActivityTracker {
  if (!tradeActivityTracker) {
    tradeActivityTracker = new TradeActivityTracker();
  }
  return tradeActivityTracker;
}
