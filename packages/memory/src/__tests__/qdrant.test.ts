import { describe, expect, it } from "vitest";
import { QdrantMemoryClient } from "../index.js";

describe("QdrantMemoryClient", () => {
  it("upserts vectors with metadata pointers and no raw text", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const client = new QdrantMemoryClient({
      url: "https://qdrant.example.com/",
      apiKey: "key",
      collection: "smriti_memories",
      fetcher: async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ result: { status: "ok" } }), { status: 200 });
      }
    });

    await client.upsert({
      userId: "user-1",
      agentId: "agent-1",
      memoryId: "memory-1",
      type: "episodic",
      skillTag: "skill:code-assistant",
      importanceScore: 0.7,
      createdAt: "2026-06-19T00:00:00.000Z",
      vector: [0.1, 0.2, 0.3]
    });

    expect(calls[0]?.url).toBe("https://qdrant.example.com/collections/smriti_memories/points?wait=true");
    expect(JSON.stringify(calls[0]?.body)).not.toContain("raw");
    expect(JSON.stringify(calls[0]?.body)).not.toContain("text");
    expect(calls[0]?.body).toEqual({
      points: [
        {
          id: "memory-1",
          vector: [0.1, 0.2, 0.3],
          payload: {
            userId: "user-1",
            agentId: "agent-1",
            memoryId: "memory-1",
            type: "episodic",
            skillTag: "skill:code-assistant",
            importanceScore: 0.7,
            createdAt: "2026-06-19T00:00:00.000Z"
          }
        }
      ]
    });
  });

  it("searches by user and agent filter", async () => {
    const calls: Array<{ body: unknown }> = [];
    const client = new QdrantMemoryClient({
      url: "https://qdrant.example.com",
      collection: "smriti_memories",
      fetcher: async (_url, init) => {
        calls.push({ body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({
          result: [
            {
              score: 0.91,
              payload: {
                userId: "user-1",
                agentId: "agent-1",
                memoryId: "memory-1",
                type: "semantic",
                importanceScore: 0.9,
                createdAt: "2026-06-19T00:00:00.000Z"
              }
            }
          ]
        }), { status: 200 });
      }
    });

    await expect(client.search({ userId: "user-1", agentId: "agent-1", vector: [0.1], limit: 5 })).resolves.toEqual([
      {
        userId: "user-1",
        agentId: "agent-1",
        memoryId: "memory-1",
        type: "semantic",
        importanceScore: 0.9,
        createdAt: "2026-06-19T00:00:00.000Z",
        score: 0.91
      }
    ]);
    expect(calls[0]?.body).toMatchObject({
      filter: {
        must: [
          { key: "userId", match: { value: "user-1" } },
          { key: "agentId", match: { value: "agent-1" } }
        ]
      },
      with_vector: false
    });
  });
});
