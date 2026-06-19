import type { ModelAdapter, NormalizedPayload, StreamChunk } from "../types/index.js";

export interface OpenAICompatibleAdapterConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxContextWindow: number;
  fetcher?: typeof fetch;
}

interface ChatCompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string;
      tool_calls?: OpenAIToolCallDelta[];
    };
    finish_reason?: string | null;
  }>;
}

interface OpenAIToolCallDelta {
  index: number;
  id?: string;
  type?: "function";
  function?: {
    name?: string;
    arguments?: string;
  };
}

interface PendingToolCall {
  name: string;
  argumentsText: string;
}

export class OpenAICompatibleAdapter implements ModelAdapter {
  readonly supportedFeatures: Array<"tools" | "json_mode"> = ["tools", "json_mode"];
  readonly maxContextWindow: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: OpenAICompatibleAdapterConfig) {
    this.maxContextWindow = config.maxContextWindow;
    this.fetcher = config.fetcher ?? fetch;
  }

  tokenize(text: string): number {
    return Math.ceil(text.length / 4);
  }

  async *complete(payload: NormalizedPayload): AsyncIterator<StreamChunk> {
    const response = await this.fetcher(`${trimTrailingSlash(this.config.baseUrl)}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: this.config.model,
        stream: true,
        messages: payload.messages,
        temperature: payload.settings.temperature,
        top_p: payload.settings.topP,
        max_tokens: payload.settings.maxTokens,
        tools: payload.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            parameters: tool.schema
          }
        }))
      })
    });

    if (!response.ok) {
      throw new Error(`Model request failed with status ${response.status}.`);
    }

    if (response.body === null) {
      throw new Error("Model response did not include a stream body.");
    }

    const pendingToolCalls = new Map<number, PendingToolCall>();

    for await (const event of readSseData(response.body)) {
      if (event === "[DONE]") {
        yield* flushToolCalls(pendingToolCalls);
        yield { type: "done" };
        return;
      }

      const chunk = JSON.parse(event) as ChatCompletionChunk;
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;

      if (typeof delta?.content === "string" && delta.content.length > 0) {
        yield { type: "token", text: delta.content };
      }

      if (delta?.tool_calls !== undefined) {
        collectToolCalls(pendingToolCalls, delta.tool_calls);
      }

      if (choice?.finish_reason === "tool_calls") {
        yield* flushToolCalls(pendingToolCalls);
      }
    }

    yield* flushToolCalls(pendingToolCalls);
    yield { type: "done" };
  }
}

async function* readSseData(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const result = await reader.read();

      if (result.done) {
        break;
      }

      buffer += decoder.decode(result.value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";

      for (const event of events) {
        const data = parseSseData(event);
        if (data !== null) {
          yield data;
        }
      }
    }

    buffer += decoder.decode();
    const data = parseSseData(buffer);
    if (data !== null) {
      yield data;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseSseData(event: string): string | null {
  const dataLines = event
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart());

  if (dataLines.length === 0) {
    return null;
  }

  return dataLines.join("\n");
}

function collectToolCalls(pendingToolCalls: Map<number, PendingToolCall>, deltas: OpenAIToolCallDelta[]): void {
  for (const delta of deltas) {
    const existing = pendingToolCalls.get(delta.index) ?? { name: "", argumentsText: "" };
    const next = {
      name: delta.function?.name ?? existing.name,
      argumentsText: existing.argumentsText + (delta.function?.arguments ?? "")
    };
    pendingToolCalls.set(delta.index, next);
  }
}

function* flushToolCalls(pendingToolCalls: Map<number, PendingToolCall>): Generator<StreamChunk> {
  for (const [, call] of [...pendingToolCalls.entries()].sort(([left], [right]) => left - right)) {
    if (call.name.length === 0) {
      continue;
    }

    yield {
      type: "tool_call",
      name: call.name,
      input: parseToolArguments(call.argumentsText)
    };
  }

  pendingToolCalls.clear();
}

function parseToolArguments(value: string): Record<string, unknown> {
  if (value.trim().length === 0) {
    return {};
  }

  const parsed = JSON.parse(value) as unknown;

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Tool call arguments must decode to an object.");
  }

  return parsed as Record<string, unknown>;
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
