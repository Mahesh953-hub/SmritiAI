import type { ModelConfig } from "./model.js";
import type { SkillBinding } from "./skill.js";
import type { TokenPolicy } from "./token-policy.js";

export interface MemoryConfig {
  enabled: boolean;
  episodicTtlDays: number | null;
  semanticTtlDays: number | null;
  skillTtlDays: number | null;
  autoMemoryThreshold: number;
  incognitoByDefault: boolean;
}

export interface ToolBinding {
  id: string;
  name: string;
  source: "built-in" | "mcp";
  enabled: boolean;
  encryptedAuthRef?: string;
}

export interface SmritiAgent {
  id: string;
  ownerId: string;
  name: string;
  systemPrompt: string;
  modelConfig: ModelConfig;
  skills: SkillBinding[];
  memoryConfig: MemoryConfig;
  tokenPolicy: TokenPolicy;
  toolBindings: ToolBinding[];
  visibility: "private" | "shared";
  isUniversal: boolean;
}
