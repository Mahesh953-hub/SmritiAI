import { describe, expect, it, vi } from "vitest";

vi.mock("@smriti/db", () => {
  const query = {
    from: () => query,
    where: () => Promise.resolve([])
  };

  return {
    db: {
      select: () => query,
      insert: () => ({ values: () => Promise.resolve(undefined) })
    },
    memories: {},
    skills: {},
    toolBindings: {},
    modelConfigs: {},
    auditLogs: {}
  };
});

vi.mock("@smriti/skills", () => {
  const builtInSkills = [
    {
      id: "skill:concise-responder",
      name: "Concise responder",
      description: "Respond concisely.",
      tokenCost: 100,
      contextInjection: { stage: "PromptAssembler" as const, payload: {} }
    }
  ];

  return {
    builtInSkills,
    resolveSkills: ({ bindings }: { bindings: Array<{ skillId: string; enabled: boolean }> }) => ({
      active: bindings
        .filter((binding) => binding.enabled)
        .flatMap((binding) => builtInSkills.filter((skill) => skill.id === binding.skillId)),
      deactivated: []
    })
  };
});

import { SmritiPipeline } from "../pipeline.js";
import type { PipelineEvent, PipelineInput, SmritiAgent } from "../../types/index.js";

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
  it("emits each stage event once and streams every mock token in order", async () => {
    const result = await new SmritiPipeline().run(input("Hi"));
    const eventTypes = result.emittedEvents.map((event) => event.event);

    expect(eventTypes).toEqual([
      "pipeline_start",
      "memory_retrieved",
      "skills_resolved",
      "token_budget",
      "stream_start",
      ...Array.from({ length: "Mock response.".length }, () => "token"),
      "memory_written",
      "pipeline_end"
    ]);
    expect(eventTypes.filter((event) => event === "token")).toHaveLength("Mock response.".length);

    const pipelineEnd = result.emittedEvents.find(
      (event): event is Extract<PipelineEvent, { event: "pipeline_end" }> => event.event === "pipeline_end"
    );
    expect(pipelineEnd?.data.tokensOut).toBeGreaterThan(0);
    expect(pipelineEnd?.data.totalLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it("classifies explicit memory operations", async () => {
    const result = await new SmritiPipeline().run(input("remember that I prefer compact answers"));

    expect(result.intent).toBe("memory-op");
    expect(result.activeSkills).toEqual(["skill:concise-responder"]);
  });
});
