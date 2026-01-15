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
    private readonly perMinute: number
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
    this.callsLastMinute = this.callsLastMinute.filter(t => t > oneMinuteAgo);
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

    // Calculate wait time
    const tokensNeeded = count - this.tokens;
    const waitTimeMs = Math.ceil(tokensNeeded / this.refillRate);

    console.log(
      `[RateLimiter:${this.name}] Waiting ${waitTimeMs}ms for ${tokensNeeded.toFixed(2)} tokens`
    );

    await this.delay(waitTimeMs);
    this.refill();
    this.tokens -= count;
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
    callsLastMinute: number;
    limitPerMinute: number;
  } {
    this.refill();
    const tokensNeeded = this.maxTokens - this.tokens;
    const timeToFullMs = tokensNeeded > 0 ? Math.ceil(tokensNeeded / this.refillRate) : 0;
    
    // Clean up old entries
    const now = Date.now();
    const oneMinuteAgo = now - 60000;
    this.callsLastMinute = this.callsLastMinute.filter(t => t > oneMinuteAgo);
    
    return {
      available: this.tokens,
      max: this.maxTokens,
      refillRatePerSec: this.refillRate * 1000,
      timeToFullMs,
      callsLastMinute: this.callsLastMinute.length,
      limitPerMinute: this.perMinute,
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
      config.read.perMinute
    );
    this.tradeLimiter = new TokenBucket(
      "trade",
      config.trade.perSecond,
      config.trade.perMinute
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

  getDetailedStatus(): {
    read: { available: number; max: number; refillRatePerSec: number; timeToFullMs: number; callsLastMinute: number; limitPerMinute: number };
    trade: { available: number; max: number; refillRatePerSec: number; timeToFullMs: number; callsLastMinute: number; limitPerMinute: number };
  } {
    return {
      read: this.readLimiter.getDetailedStatus(),
      trade: this.tradeLimiter.getDetailedStatus(),
    };
  }
}

