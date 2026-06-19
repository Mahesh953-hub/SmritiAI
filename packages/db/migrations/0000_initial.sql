CREATE TYPE "agent_visibility" AS ENUM ('private', 'shared');
CREATE TYPE "engine_tier" AS ENUM ('fast', 'balanced', 'powerful', 'local');
CREATE TYPE "session_status" AS ENUM ('active', 'revoked', 'expired');
CREATE TYPE "skill_author" AS ENUM ('system', 'user');
CREATE TYPE "tool_source" AS ENUM ('built-in', 'mcp');
CREATE TYPE "memory_type" AS ENUM ('episodic', 'semantic', 'working', 'skill');
CREATE TYPE "audit_severity" AS ENUM ('info', 'warn', 'error');

CREATE TABLE "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "clerk_user_id" varchar(191) NOT NULL,
  "email_hash" varchar(128),
  "locale" varchar(32) DEFAULT 'en' NOT NULL,
  "timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
  "is_owner" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "users_clerk_user_id_idx" ON "users" ("clerk_user_id");

CREATE TABLE "agents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "name" varchar(120) DEFAULT 'Smriti' NOT NULL,
  "encrypted_system_prompt" text NOT NULL,
  "visibility" "agent_visibility" DEFAULT 'private' NOT NULL,
  "is_universal" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "agents_owner_id_idx" ON "agents" ("owner_id");
CREATE INDEX "agents_universal_idx" ON "agents" ("is_universal");

CREATE TABLE "model_configs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "tier" "engine_tier" DEFAULT 'balanced' NOT NULL,
  "encrypted_provider_ref" text NOT NULL,
  "encrypted_api_key_ref" text,
  "temperature" real DEFAULT 0.2 NOT NULL,
  "top_p" real DEFAULT 1 NOT NULL,
  "max_tokens" integer DEFAULT 1024 NOT NULL,
  "fallback_tier" "engine_tier",
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "model_configs_agent_id_idx" ON "model_configs" ("agent_id");

CREATE TABLE "token_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "hard_limit" integer DEFAULT 8192 NOT NULL,
  "response_reserve" integer DEFAULT 1024 NOT NULL,
  "memory_budget" integer DEFAULT 1500 NOT NULL,
  "skill_budget" integer DEFAULT 1000 NOT NULL,
  "compression_threshold" real DEFAULT 0.85 NOT NULL,
  "strategy" varchar(32) DEFAULT 'balanced' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "token_policies_agent_id_idx" ON "token_policies" ("agent_id");

CREATE TABLE "memory_configs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "enabled" boolean DEFAULT true NOT NULL,
  "episodic_ttl_days" integer DEFAULT 30,
  "semantic_ttl_days" integer,
  "skill_ttl_days" integer,
  "auto_memory_threshold" real DEFAULT 0.4 NOT NULL,
  "incognito_by_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "memory_configs_agent_id_idx" ON "memory_configs" ("agent_id");

CREATE TABLE "internal_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "token_hash" varchar(128) NOT NULL,
  "status" "session_status" DEFAULT 'active' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "internal_sessions_token_hash_idx" ON "internal_sessions" ("token_hash");
CREATE INDEX "internal_sessions_user_id_idx" ON "internal_sessions" ("user_id");

CREATE TABLE "skills" (
  "id" varchar(191) PRIMARY KEY NOT NULL,
  "owner_id" uuid REFERENCES "users"("id") ON DELETE cascade,
  "name" varchar(160) NOT NULL,
  "version" varchar(64) NOT NULL,
  "description" text NOT NULL,
  "author" "skill_author" DEFAULT 'system' NOT NULL,
  "schema" jsonb NOT NULL,
  "token_cost" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "skills_owner_id_idx" ON "skills" ("owner_id");

CREATE TABLE "skill_bindings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "skill_id" varchar(191) NOT NULL REFERENCES "skills"("id") ON DELETE cascade,
  "enabled" boolean DEFAULT true NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "skill_bindings_agent_skill_idx" ON "skill_bindings" ("agent_id", "skill_id");

CREATE TABLE "tool_bindings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "name" varchar(191) NOT NULL,
  "source" "tool_source" DEFAULT 'built-in' NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "encrypted_auth_ref" text,
  "capability_manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "tool_bindings_agent_id_idx" ON "tool_bindings" ("agent_id");

CREATE TABLE "memories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "type" "memory_type" NOT NULL,
  "skill_tag" varchar(191),
  "importance_score" real DEFAULT 0 NOT NULL,
  "encrypted_payload" text NOT NULL,
  "vector_id" varchar(191),
  "archived" boolean DEFAULT false NOT NULL,
  "expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "memories_user_agent_idx" ON "memories" ("user_id", "agent_id");
CREATE INDEX "memories_vector_id_idx" ON "memories" ("vector_id");
CREATE INDEX "memories_skill_tag_idx" ON "memories" ("skill_tag");

CREATE TABLE "audit_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "request_id" uuid NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "agent_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "severity" "audit_severity" DEFAULT 'info' NOT NULL,
  "stage" varchar(80) NOT NULL,
  "event_type" varchar(120) NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "latency_ms" integer,
  "tokens_in" integer,
  "tokens_out" integer,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX "audit_logs_request_id_idx" ON "audit_logs" ("request_id");
CREATE INDEX "audit_logs_user_id_idx" ON "audit_logs" ("user_id");
