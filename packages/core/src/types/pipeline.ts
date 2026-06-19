import type { SmritiAgent } from "./agent.js";
import type { PipelineEvent, RetrievedMemoryPreview, TokenBudgetSnapshot } from "./events.js";
import type { NormalizedPayload } from "./model.js";

export interface PipelineInput {
  requestId: string;
  userId: string;
  message: string;
  agent: SmritiAgent;
  timestamp: string;
}

export interface PipelineContext extends PipelineInput {
  intent: "question" | "task" | "memory-op" | "skill-trigger" | "settings-op";
  inputTokens: number;
  retrievedMemories: RetrievedMemoryPreview[];
  activeSkills: string[];
  deactivatedSkills: string[];
  tokenBudget: TokenBudgetSnapshot;
  prompt?: NormalizedPayload;
  responseText: string;
  emittedEvents: PipelineEvent[];
}

export interface PipelineStageHandler {
  readonly stage: string;
  run(context: PipelineContext, onEvent: (event: PipelineEvent) => void | Promise<void>): Promise<PipelineContext>;
}
