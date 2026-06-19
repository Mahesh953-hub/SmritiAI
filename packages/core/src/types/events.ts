import type { SmritiError } from "./errors.js";

export type PipelineEvent =
  | { event: "pipeline_start"; data: { requestId: string; timestamp: string } }
  | { event: "memory_retrieved"; data: { count: number; chunks: RetrievedMemoryPreview[] } }
  | { event: "skills_resolved"; data: { active: string[]; deactivated: string[] } }
  | { event: "token_budget"; data: TokenBudgetSnapshot }
  | { event: "stream_start"; data: Record<string, never> }
  | { event: "token"; data: { text: string } }
  | { event: "tool_call_start"; data: { toolName: string; input: Record<string, unknown> } }
  | { event: "tool_call_end"; data: { toolName: string; output: unknown; latencyMs: number } }
  | { event: "memory_written"; data: { count: number; importanceScore: number } }
  | { event: "pipeline_end"; data: { tokensIn: number; tokensOut: number; totalLatencyMs: number; cacheHit: boolean } }
  | { event: "error"; data: { error: SmritiError; message: string } };

export interface RetrievedMemoryPreview {
  id: string;
  relevance: number;
  preview: string;
}

export interface TokenBudgetSnapshot {
  total: number;
  system: number;
  memory: number;
  skills: number;
  message: number;
  reserved: number;
}
