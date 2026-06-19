export type CacheNamespace = "prompt_cache" | "embedding_cache" | "session_cache" | "rate_limit";

export async function createCacheKey(namespace: CacheNamespace, value: string): Promise<string> {
  const hash = await sha256Hex(value);
  return `${namespace}:${hash}`;
}

export function assertCacheNamespace(value: string): asserts value is CacheNamespace {
  if (value !== "prompt_cache" && value !== "embedding_cache" && value !== "session_cache" && value !== "rate_limit") {
    throw new Error(`Unknown cache namespace: ${value}`);
  }
}

async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", encoded.slice().buffer);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
