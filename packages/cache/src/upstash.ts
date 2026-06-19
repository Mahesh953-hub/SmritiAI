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
