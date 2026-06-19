import { describe, expect, it } from "vitest";
import { UpstashCache } from "../index.js";

describe("UpstashCache", () => {
  it("stores JSON through Redis REST commands without exposing raw key material", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const cache = new UpstashCache({
      url: "https://redis.example.com/",
      token: "token",
      fetcher: async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
      }
    });

    await cache.setJson("prompt_cache", "raw prompt text", { answer: "cached" }, { ttlSeconds: 60 });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://redis.example.com");
    expect(calls[0]?.body).toEqual(["SET", expect.stringMatching(/^prompt_cache:[a-f0-9]{64}$/u), JSON.stringify({ answer: "cached" }), "EX", "60"]);
    expect(JSON.stringify(calls[0]?.body)).not.toContain("raw prompt text");
  });
});
