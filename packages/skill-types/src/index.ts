export type Intent = "question" | "task" | "memory-op" | "skill-trigger" | "settings-op";

export interface TriggerCondition {
  kind: "intent" | "keyword" | "file" | "manual";
  value: string;
}

export interface ContextInjection {
  stage: "SkillResolver" | "PromptAssembler" | "ResponseProcessor";
  payload: Record<string, unknown>;
}

export interface Skill {
  id: string;
  name: string;
  version: string;
  description: string;
  triggerConditions: TriggerCondition[];
  contextInjection: ContextInjection;
  tokenCost: number;
  memoryTags: string[];
  toolDependencies: string[];
  outputSchema?: Record<string, unknown>;
  postProcessor?: string;
  conflictsWith: string[];
  author: "system" | string;
}

export interface SkillBinding {
  skillId: string;
  enabled: boolean;
  priority: number;
  config: Record<string, unknown>;
}
