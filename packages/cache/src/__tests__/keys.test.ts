import { describe, expect, it } from "vitest";
import { assertCacheNamespace, createCacheKey } from "../index.js";

describe("cache keys", () => {
  it("uses the three required Redis namespaces", async () => {
    await expect(createCacheKey("prompt_cache", "same input")).resolves.toMatch(/^prompt_cache:[a-f0-9]{64}$/u);
    await expect(createCacheKey("embedding_cache", "same input")).resolves.toMatch(/^embedding_cache:[a-f0-9]{64}$/u);
    await expect(createCacheKey("session_cache", "same input")).resolves.toMatch(/^session_cache:[a-f0-9]{64}$/u);
  });

  it("rejects unknown namespaces", () => {
    expect(() => assertCacheNamespace("response_cache")).toThrow("Unknown cache namespace");
  });
});
