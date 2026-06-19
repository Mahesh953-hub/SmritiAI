export interface ModelConfig {
  tier: "fast" | "balanced" | "powerful" | "local";
  providerRef: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  fallbackTier?: "fast" | "balanced" | "powerful" | "local";
}

export interface NormalizedPayload {
  requestId: string;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content: string;
  }>;
  settings: Pick<ModelConfig, "temperature" | "topP" | "maxTokens">;
  tools: Array<{
    name: string;
    schema: Record<string, unknown>;
  }>;
}

export type StreamChunk =
  | { type: "token"; text: string }
  | { type: "tool_call"; name: string; input: Record<string, unknown> }
  | { type: "done" };

export interface ModelAdapter {
  complete(payload: NormalizedPayload): AsyncIterator<StreamChunk>;
  tokenize(text: string): number;
  maxContextWindow: number;
  supportedFeatures: Array<"tools" | "vision" | "json_mode" | "prompt_cache">;
}
