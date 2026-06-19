import { relations, sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from "drizzle-orm/pg-core";

export const agentVisibility = pgEnum("agent_visibility", ["private", "shared"]);
export const engineTier = pgEnum("engine_tier", ["fast", "balanced", "powerful", "local"]);
export const sessionStatus = pgEnum("session_status", ["active", "revoked", "expired"]);
export const skillAuthor = pgEnum("skill_author", ["system", "user"]);
export const toolSource = pgEnum("tool_source", ["built-in", "mcp"]);
export const memoryType = pgEnum("memory_type", ["episodic", "semantic", "working", "skill"]);
export const auditSeverity = pgEnum("audit_severity", ["info", "warn", "error"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull()
};

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clerkUserId: varchar("clerk_user_id", { length: 191 }).notNull(),
    emailHash: varchar("email_hash", { length: 128 }),
    locale: varchar("locale", { length: 32 }).default("en").notNull(),
    timezone: varchar("timezone", { length: 64 }).default("UTC").notNull(),
    isOwner: boolean("is_owner").default(false).notNull(),
    ...timestamps
  },
  (table) => [uniqueIndex("users_clerk_user_id_idx").on(table.clerkUserId)]
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
    name: varchar("name", { length: 120 }).default("Smriti").notNull(),
    encryptedSystemPrompt: text("encrypted_system_prompt").notNull(),
    visibility: agentVisibility("visibility").default("private").notNull(),
    isUniversal: boolean("is_universal").default(false).notNull(),
    ...timestamps
  },
  (table) => [index("agents_owner_id_idx").on(table.ownerId), index("agents_universal_idx").on(table.isUniversal)]
);

export const modelConfigs = pgTable(
  "model_configs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    tier: engineTier("tier").default("balanced").notNull(),
    encryptedProviderRef: text("encrypted_provider_ref").notNull(),
    encryptedApiKeyRef: text("encrypted_api_key_ref"),
    temperature: real("temperature").default(0.2).notNull(),
    topP: real("top_p").default(1).notNull(),
    maxTokens: integer("max_tokens").default(1024).notNull(),
    fallbackTier: engineTier("fallback_tier"),
    ...timestamps
  },
  (table) => [uniqueIndex("model_configs_agent_id_idx").on(table.agentId)]
);

export const tokenPolicies = pgTable(
  "token_policies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    hardLimit: integer("hard_limit").default(8192).notNull(),
    responseReserve: integer("response_reserve").default(1024).notNull(),
    memoryBudget: integer("memory_budget").default(1500).notNull(),
    skillBudget: integer("skill_budget").default(1000).notNull(),
    compressionThreshold: real("compression_threshold").default(0.85).notNull(),
    strategy: varchar("strategy", { length: 32 }).default("balanced").notNull(),
    ...timestamps
  },
  (table) => [uniqueIndex("token_policies_agent_id_idx").on(table.agentId)]
);

export const memoryConfigs = pgTable(
  "memory_configs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    episodicTtlDays: integer("episodic_ttl_days").default(30),
    semanticTtlDays: integer("semantic_ttl_days"),
    skillTtlDays: integer("skill_ttl_days"),
    autoMemoryThreshold: real("auto_memory_threshold").default(0.4).notNull(),
    incognitoByDefault: boolean("incognito_by_default").default(false).notNull(),
    ...timestamps
  },
  (table) => [uniqueIndex("memory_configs_agent_id_idx").on(table.agentId)]
);

export const internalSessions = pgTable(
  "internal_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
    tokenHash: varchar("token_hash", { length: 128 }).notNull(),
    status: sessionStatus("status").default("active").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps
  },
  (table) => [uniqueIndex("internal_sessions_token_hash_idx").on(table.tokenHash), index("internal_sessions_user_id_idx").on(table.userId)]
);

export const skills = pgTable(
  "skills",
  {
    id: varchar("id", { length: 191 }).primaryKey(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    version: varchar("version", { length: 64 }).notNull(),
    description: text("description").notNull(),
    author: skillAuthor("author").default("system").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull(),
    tokenCost: integer("token_cost").default(0).notNull(),
    ...timestamps
  },
  (table) => [index("skills_owner_id_idx").on(table.ownerId)]
);

export const skillBindings = pgTable(
  "skill_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    skillId: varchar("skill_id", { length: 191 }).references(() => skills.id, { onDelete: "cascade" }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    priority: integer("priority").default(0).notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`).notNull(),
    ...timestamps
  },
  (table) => [uniqueIndex("skill_bindings_agent_skill_idx").on(table.agentId, table.skillId)]
);

export const toolBindings = pgTable(
  "tool_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    name: varchar("name", { length: 191 }).notNull(),
    source: toolSource("source").default("built-in").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    encryptedAuthRef: text("encrypted_auth_ref"),
    capabilityManifest: jsonb("capability_manifest").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`).notNull(),
    ...timestamps
  },
  (table) => [index("tool_bindings_agent_id_idx").on(table.agentId)]
);

export const memories = pgTable(
  "memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    type: memoryType("type").notNull(),
    skillTag: varchar("skill_tag", { length: 191 }),
    importanceScore: real("importance_score").default(0).notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    vectorId: varchar("vector_id", { length: 191 }),
    archived: boolean("archived").default(false).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ...timestamps
  },
  (table) => [
    index("memories_user_agent_idx").on(table.userId, table.agentId),
    index("memories_vector_id_idx").on(table.vectorId),
    index("memories_skill_tag_idx").on(table.skillTag)
  ]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "cascade" }).notNull(),
    severity: auditSeverity("severity").default("info").notNull(),
    stage: varchar("stage", { length: 80 }).notNull(),
    eventType: varchar("event_type", { length: 120 }).notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`).notNull(),
    latencyMs: integer("latency_ms"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
  },
  (table) => [index("audit_logs_request_id_idx").on(table.requestId), index("audit_logs_user_id_idx").on(table.userId)]
);

export const usersRelations = relations(users, ({ many }) => ({
  agents: many(agents),
  sessions: many(internalSessions),
  memories: many(memories),
  auditLogs: many(auditLogs)
}));

export const agentsRelations = relations(agents, ({ one, many }) => ({
  owner: one(users, { fields: [agents.ownerId], references: [users.id] }),
  modelConfig: one(modelConfigs),
  tokenPolicy: one(tokenPolicies),
  memoryConfig: one(memoryConfigs),
  skillBindings: many(skillBindings),
  toolBindings: many(toolBindings),
  memories: many(memories),
  auditLogs: many(auditLogs)
}));

export const memoriesRelations = relations(memories, ({ one }) => ({
  user: one(users, { fields: [memories.userId], references: [users.id] }),
  agent: one(agents, { fields: [memories.agentId], references: [agents.id] })
}));
