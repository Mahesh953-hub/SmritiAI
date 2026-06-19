import { describe, expect, it } from "vitest";
import { OpenAICompatibleAdapter } from "../openai-compatible.js";
import type { NormalizedPayload, StreamChunk } from "../../types/index.js";

const payload: NormalizedPayload = {
  requestId: "request-1",
  messages: [{ role: "user", content: "Hi" }],
  settings: { temperature: 0.2, topP: 1, maxTokens: 32 },
  tools: [{ name: "lookup", schema: { type: "object", properties: { query: { type: "string" } } } }]
};

describe("OpenAICompatibleAdapter", () => {
  it("streams token chunks and a done marker from SSE", async () => {
    const adapter = new OpenAICompatibleAdapter({
      baseUrl: "https://api.example.com/v1/",
      apiKey: "secret",
      model: "internal-model",
      maxContextWindow: 8192,
      fetcher: async (url, init) => {
        expect(String(url)).toBe("https://api.example.com/v1/chat/completions");
        const body = JSON.parse(String(init?.body)) as { stream: boolean; model: string; tools: unknown[] };
        expect(body).toMatchObject({ stream: true, model: "internal-model" });
        expect(body.tools).toHaveLength(1);

        return new Response(streamFrom([
          sse({ choices: [{ delta: { content: "Hey" } }] }),
          sse({ choices: [{ delta: { content: "." } }] }),
          done()
        ]), { status: 200 });
      }
    });

    await expect(collect(adapter.complete(payload))).resolves.toEqual([
      { type: "token", text: "Hey" },
      { type: "token", text: "." },
      { type: "done" }
    ]);
  });

  it("collects streamed tool-call fragments", async () => {
    const adapter = new OpenAICompatibleAdapter({
      baseUrl: "https://api.example.com/v1",
      apiKey: "secret",
      model: "internal-model",
      maxContextWindow: 8192,
      fetcher: async () => new Response(streamFrom([
        sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "lookup", arguments: '{"query":' } }] } }] }),
        sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"memory"}' } }] }, finish_reason: "tool_calls" }] }),
        done()
      ]), { status: 200 })
    });

    await expect(collect(adapter.complete(payload))).resolves.toEqual([
      { type: "tool_call", name: "lookup", input: { query: "memory" } },
      { type: "done" }
    ]);
  });
});

async function collect(iterator: AsyncIterator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];

  while (true) {
    const next = await iterator.next();
    if (next.done === true) {
      return chunks;
    }
    chunks.push(next.value);
  }
}

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
}

function sse(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function done(): string {
  return "data: [DONE]\n\n";
}
