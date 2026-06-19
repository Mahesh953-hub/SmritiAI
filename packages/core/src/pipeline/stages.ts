import type { PipelineContext, PipelineStageHandler } from "../types/index.js";

abstract class PassThroughStage implements PipelineStageHandler {
  abstract readonly stage: string;

  async run(context: PipelineContext): Promise<PipelineContext> {
    return context;
  }
}

export class InputProcessor extends PassThroughStage {
  readonly stage = "InputProcessor";

  override async run(context: PipelineContext): Promise<PipelineContext> {
    return {
      ...context,
      intent: classifyIntent(context.message),
      inputTokens: estimateTokens(context.message)
    };
  }
}

export class MemoryRetriever extends PassThroughStage {
  readonly stage = "MemoryRetriever";
}

export class SkillResolver extends PassThroughStage {
  readonly stage = "SkillResolver";

  override async run(context: PipelineContext): Promise<PipelineContext> {
    const activeSkills = context.agent.skills
      .filter((skill) => skill.enabled)
      .sort((left, right) => left.priority - right.priority)
      .map((skill) => skill.skillId);

    return { ...context, activeSkills };
  }
}

export class TokenBudgetManager extends PassThroughStage {
  readonly stage = "TokenBudgetManager";

  override async run(context: PipelineContext): Promise<PipelineContext> {
    return {
      ...context,
      tokenBudget: {
        total: context.agent.tokenPolicy.hardLimit,
        system: estimateTokens(context.agent.systemPrompt),
        memory: 0,
        skills: context.activeSkills.length * 100,
        message: context.inputTokens,
        reserved: context.agent.tokenPolicy.responseReserve
      }
    };
  }
}

export class PromptAssembler extends PassThroughStage {
  readonly stage = "PromptAssembler";

  override async run(context: PipelineContext): Promise<PipelineContext> {
    return {
      ...context,
      prompt: {
        requestId: context.requestId,
        messages: [
          { role: "system", content: context.agent.systemPrompt },
          { role: "user", content: context.message }
        ],
        settings: {
          temperature: context.agent.modelConfig.temperature,
          topP: context.agent.modelConfig.topP,
          maxTokens: context.agent.modelConfig.maxTokens
        },
        tools: []
      }
    };
  }
}

export class ModelRouter extends PassThroughStage {
  readonly stage = "ModelRouter";
}

export class ToolCallInterceptor extends PassThroughStage {
  readonly stage = "ToolCallInterceptor";
}

export class ResponseProcessor extends PassThroughStage {
  readonly stage = "ResponseProcessor";
}

export class MemoryWriter extends PassThroughStage {
  readonly stage = "MemoryWriter";
}

export class AuditLogger extends PassThroughStage {
  readonly stage = "AuditLogger";
}

export const defaultPipelineStages = [
  new InputProcessor(),
  new MemoryRetriever(),
  new SkillResolver(),
  new TokenBudgetManager(),
  new PromptAssembler(),
  new ModelRouter(),
  new ToolCallInterceptor(),
  new ResponseProcessor(),
  new MemoryWriter(),
  new AuditLogger()
] satisfies PipelineStageHandler[];

function classifyIntent(message: string): PipelineContext["intent"] {
  const normalized = message.trim().toLowerCase();

  if (normalized.startsWith("remember") || normalized.startsWith("forget")) {
    return "memory-op";
  }

  if (normalized.startsWith("set ") || normalized.startsWith("configure ")) {
    return "settings-op";
  }

  if (normalized.includes("build") || normalized.includes("fix") || normalized.includes("implement")) {
    return "task";
  }

  return "question";
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
