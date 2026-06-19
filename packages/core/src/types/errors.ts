export type PipelineStage =
  | "InputProcessor"
  | "MemoryRetriever"
  | "SkillResolver"
  | "TokenBudgetManager"
  | "PromptAssembler"
  | "ModelRouter"
  | "ToolCallInterceptor"
  | "ResponseProcessor"
  | "MemoryWriter"
  | "AuditLogger"
  | "API"
  | "any";

export type SmritiError =
  | { code: "TOKEN_BUDGET_EXCEEDED"; stage: "TokenBudgetManager"; fatal: false }
  | { code: "MODEL_API_FAILURE"; stage: "ModelRouter"; fatal: false; retryable: true }
  | { code: "MODEL_RATE_LIMITED"; stage: "ModelRouter"; fatal: false; retryable: true; retryAfter: number }
  | { code: "TOOL_CALL_FAILED"; stage: "ToolCallInterceptor"; fatal: false; toolName: string }
  | { code: "MEMORY_WRITE_FAILED"; stage: "MemoryWriter"; fatal: false }
  | { code: "MEMORY_RETRIEVAL_FAILED"; stage: "MemoryRetriever"; fatal: false }
  | { code: "SKILL_CONFLICT"; stage: "SkillResolver"; fatal: false; conflictingSkills: string[] }
  | { code: "SKILL_TOKEN_OVERFLOW"; stage: "TokenBudgetManager"; fatal: false; deactivated: string[] }
  | { code: "VECTOR_DB_UNREACHABLE"; stage: "MemoryRetriever"; fatal: false }
  | { code: "CACHE_MISS_ACCEPTABLE"; stage: "any"; fatal: false }
  | { code: "AUTH_INVALID"; stage: "API"; fatal: true }
  | { code: "KEY_DECRYPTION_FAILED"; stage: "ModelRouter"; fatal: true }
  | { code: "PIPELINE_CORRUPTED"; stage: "any"; fatal: true };
