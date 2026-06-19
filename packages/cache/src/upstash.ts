import type { CacheNamespace } from "./keys.js";
import { createCacheKey } from "./keys.js";

export interface UpstashCacheConfig {
  url: string;
  token: string;
  fetcher?: typeof fetch;
}

export interface SetCacheOptions {
  ttlSeconds?: number;
}

interface UpstashResponse<T> {
  result: T;
  error?: string;
}

export class UpstashCache {
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: UpstashCacheConfig) {
    this.fetcher = config.fetcher ?? fetch;
  }

  async getJson<T>(namespace: CacheNamespace, keyMaterial: string): Promise<T | null> {
    const key = await createCacheKey(namespace, keyMaterial);
    const response = await this.command<string | null>(["GET", key]);

    if (response === null) {
      return null;
    }

    return JSON.parse(response) as T;
  }

  async setJson(namespace: CacheNamespace, keyMaterial: string, value: unknown, options: SetCacheOptions = {}): Promise<void> {
    const key = await createCacheKey(namespace, keyMaterial);
    const command = options.ttlSeconds === undefined
      ? ["SET", key, JSON.stringify(value)]
      : ["SET", key, JSON.stringify(value), "EX", String(options.ttlSeconds)];

    await this.command<string>(command);
  }

  async deleteJson(namespace: CacheNamespace, keyMaterial: string): Promise<void> {
    const key = await createCacheKey(namespace, keyMaterial);
    await this.command<number>(["DEL", key]);
  }

  async checkRateLimit(
    userId: string,
    endpoint: string,
    maxTokens: number,
    refillRatePerSecond: number,
    now: number = Date.now()
  ): Promise<{ allowed: boolean; remaining: number; resetMs: number }> {
    const key = `${userId}:${endpoint}`;
    interface BucketState {
      tokens: number;
      lastRefilled: number;
    }
    const state = await this.getJson<BucketState>("rate_limit", key);
    if (!state) {
      const newState: BucketState = {
        tokens: maxTokens - 1,
        lastRefilled: now
      };
      await this.setJson("rate_limit", key, newState, { ttlSeconds: 3600 });
      return {
        allowed: true,
        remaining: maxTokens - 1,
        resetMs: Math.ceil(now + (1 / refillRatePerSecond) * 1000)
      };
    }

    const elapsedSeconds = Math.max(0, (now - state.lastRefilled) / 1000);
    const refilledTokens = state.tokens + elapsedSeconds * refillRatePerSecond;
    const currentTokens = Math.min(maxTokens, refilledTokens);

    if (currentTokens < 1) {
      const resetTime = Math.ceil(state.lastRefilled + ((maxTokens - state.tokens) / refillRatePerSecond) * 1000);
      return {
        allowed: false,
        remaining: 0,
        resetMs: resetTime
      };
    }

    const updatedState: BucketState = {
      tokens: currentTokens - 1,
      lastRefilled: now
    };
    await this.setJson("rate_limit", key, updatedState, { ttlSeconds: 3600 });
    return {
      allowed: true,
      remaining: Math.floor(currentTokens - 1),
      resetMs: Math.ceil(now + ((maxTokens - (currentTokens - 1)) / refillRatePerSecond) * 1000)
    };
  }

  private async command<T>(command: string[]): Promise<T> {
    const response = await this.fetcher(trimTrailingSlash(this.config.url), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command)
    });

    if (!response.ok) {
      throw new Error(`Redis command failed with status ${response.status}.`);
    }

    const payload = (await response.json()) as UpstashResponse<T>;

    if (payload.error !== undefined) {
      throw new Error(payload.error);
    }

    return payload.result;
  }
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
