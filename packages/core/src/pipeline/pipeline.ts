import type { PipelineContext, PipelineEvent, PipelineInput, PipelineStageHandler } from "../types/index.js";
import { defaultPipelineStages } from "./stages.js";

export class SmritiPipeline {
  constructor(private readonly stages: PipelineStageHandler[] = defaultPipelineStages) {}

  async run(
    input: PipelineInput,
    onEvent?: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    let context = createInitialContext(input);

    const handleEvent = async (event: PipelineEvent) => {
      context = emit(context, event);
      if (onEvent) {
        await onEvent(event);
      }
    };

    await handleEvent({
      event: "pipeline_start",
      data: { requestId: input.requestId, timestamp: input.timestamp }
    });

    for (const stage of this.stages) {
      context = await stage.run(context, handleEvent);
      const stageEvent = getStageEvent(context, stage.stage);
      if (stageEvent !== null) {
        await handleEvent(stageEvent);
      }
    }

    await handleEvent({
      event: "pipeline_end",
      data: { tokensIn: context.inputTokens, tokensOut: 0, totalLatencyMs: 0, cacheHit: false }
    });

    return context;
  }
}

function createInitialContext(input: PipelineInput): PipelineContext {
  return {
    ...input,
    intent: "question",
    inputTokens: 0,
    retrievedMemories: [],
    activeSkills: [],
    deactivatedSkills: [],
    tokenBudget: {
      total: input.agent.tokenPolicy.hardLimit,
      system: 0,
      memory: 0,
      skills: 0,
      message: 0,
      reserved: input.agent.tokenPolicy.responseReserve
    },
    responseText: "",
    emittedEvents: []
  };
}

function emit(context: PipelineContext, event: PipelineEvent): PipelineContext {
  return { ...context, emittedEvents: [...context.emittedEvents, event] };
}

function getStageEvent(context: PipelineContext, stage: string): PipelineEvent | null {
  if (stage === "MemoryRetriever") {
    return { event: "memory_retrieved", data: { count: 0, chunks: [] } };
  }

  if (stage === "SkillResolver") {
    return {
      event: "skills_resolved",
      data: { active: context.activeSkills, deactivated: context.deactivatedSkills }
    };
  }

  if (stage === "TokenBudgetManager") {
    return { event: "token_budget", data: context.tokenBudget };
  }

  if (stage === "ModelRouter") {
    return { event: "stream_start", data: {} };
  }

  if (stage === "MemoryWriter") {
    return { event: "memory_written", data: { count: 0, importanceScore: 0 } };
  }

  return null;
}
