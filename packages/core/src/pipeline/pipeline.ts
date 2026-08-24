import type { PipelineContext, PipelineEvent, PipelineInput, PipelineStageHandler } from "../types/index.js";
import { defaultPipelineStages, estimateTokens } from "./stages.js";

export class SmritiPipeline {
  constructor(private readonly stages: PipelineStageHandler[] = defaultPipelineStages) {}

  async run(
    input: PipelineInput,
    onEvent?: (event: PipelineEvent) => void | Promise<void>
  ): Promise<PipelineContext> {
    let context = createInitialContext(input);
    const allEvents: PipelineEvent[] = [];
    const startedAt = Date.now();

    const handleEvent = async (event: PipelineEvent) => {
      allEvents.push(event);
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
    }

    await handleEvent({
      event: "pipeline_end",
      data: {
        tokensIn: context.inputTokens,
        tokensOut: estimateTokens(context.responseText),
        totalLatencyMs: Date.now() - startedAt,
        cacheHit: false
      }
    });

    return { ...context, emittedEvents: allEvents };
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
