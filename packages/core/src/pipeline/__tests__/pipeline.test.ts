import { describe, expect, it } from "vitest";
import { SmritiPipeline } from "../pipeline.js";
import type { PipelineInput, SmritiAgent } from "../../types/index.js";

const agent: SmritiAgent = {
  id: "agent-1",
  ownerId: "user-1",
  name: "Smriti",
  systemPrompt: "Respond concisely.",
  modelConfig: {
    tier: "balanced",
    providerRef: "dev",
    temperature: 0.2,
    topP: 1,
    maxTokens: 1024
  },
  skills: [{ skillId: "skill:concise-responder", enabled: true, priority: 0, config: {} }],
  memoryConfig: {
    enabled: true,
    episodicTtlDays: 30,
    semanticTtlDays: null,
    skillTtlDays: null,
    autoMemoryThreshold: 0.4,
    incognitoByDefault: false
  },
  tokenPolicy: {
    hardLimit: 8192,
    responseReserve: 1024,
    memoryBudget: 1500,
    skillBudget: 1000,
    compressionThreshold: 0.85,
    strategy: "balanced"
  },
  toolBindings: [],
  visibility: "private",
  isUniversal: false
};

function input(message: string): PipelineInput {
  return {
    requestId: "request-1",
    userId: "user-1",
    message,
    agent,
    timestamp: "2026-06-19T00:00:00.000Z"
  };
}

describe("SmritiPipeline scaffold", () => {
  it("preserves the required event order for a basic query", async () => {
    const result = await new SmritiPipeline().run(input("Hi"));

    expect(result.emittedEvents.map((event) => event.event)).toEqual([
      "pipeline_start",
      "memory_retrieved",
      "skills_resolved",
      "token_budget",
      "stream_start",
      "memory_written",
      "pipeline_end"
    ]);
  });

  it("classifies explicit memory operations", async () => {
    const result = await new SmritiPipeline().run(input("remember that I prefer compact answers"));

    expect(result.intent).toBe("memory-op");
    expect(result.activeSkills).toEqual(["skill:concise-responder"]);
  });
});
