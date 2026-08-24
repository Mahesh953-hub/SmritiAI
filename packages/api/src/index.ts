import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import * as crypto from "crypto";
import { isSafeMcpUrl, SmritiPipeline, type PipelineEvent, type SmritiAgent } from "@smriti/core";
import {
  db,
  agents,
  modelConfigs,
  memoryConfigs,
  tokenPolicies,
  users,
  internalSessions,
  memories,
  skills,
  skillBindings,
  toolBindings,
  auditLogs
} from "@smriti/db";
import { eq, and, or } from "drizzle-orm";
import {
  verifyIdentity,
  hashSessionToken,
  createInternalSessionToken,
  decryptForUser,
  encryptForUser,
  parseEncryptedPayload,
  serializeEncryptedPayload,
  type ClerkVerifierConfig
} from "@smriti/auth";
import { UpstashCache } from "@smriti/cache";

const requestIdHeader = "X-Request-Id";
const DEV_USER_ID = "00000000-0000-0000-0000-000000000001";
const DEV_AGENT_ID = "00000000-0000-0000-0000-000000000002";

// Initialize Upstash Redis cache for rate limiting
let cache: UpstashCache | null = null;
if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
  cache = new UpstashCache({
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN
  });
}

// Zod validation schemas
const QuerySchema = z.object({
  message: z.string().min(1)
}).strict();

const CreateSkillSchema = z.object({
  name: z.string().min(1),
  version: z.string().default("1.0.0"),
  description: z.string().default(""),
  triggerConditions: z.array(z.string()).default([]),
  contextInjection: z.record(z.string(), z.any()).default({}),
  memoryTags: z.array(z.string()).default([]),
  toolDependencies: z.array(z.string()).default([]),
  conflictsWith: z.array(z.string()).default([]),
  tokenCost: z.number().int().nonnegative().default(100)
}).strict();

const ToggleSkillSchema = z.object({
  enabled: z.boolean()
}).strict();

const CreateMcpToolSchema = z.object({
  name: z.string().min(1),
  url: z.string().url().refine(isSafeMcpUrl, {
    message: "MCP server URL must be a public https:// address, not a private, loopback, or link-local host."
  })
}).strict();

const UpdateSettingsSchema = z.object({
  agentName: z.string().min(1).optional(),
  tier: z.enum(["fast", "balanced", "powerful", "local"]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  memoryEnabled: z.boolean().optional(),
  hardLimit: z.number().int().positive().optional(),
  compressionStrategy: z.string().optional()
}).strict();

type Variables = {
  userId: string;
  agent: SmritiAgent;
};

export const app = new Hono<{ Variables: Variables }>();

// Helper to construct Clerk configuration matching strict tsconfig rules
function getClerkConfig(): ClerkVerifierConfig {
  const config: ClerkVerifierConfig = {
    allowDevFallback: process.env.NODE_ENV !== "production",
    devUserId: DEV_USER_ID,
    nodeEnv: process.env.NODE_ENV ?? "development"
  };
  if (process.env.CLERK_ISSUER) {
    config.issuer = process.env.CLERK_ISSUER;
  }
  if (process.env.CLERK_JWKS_URL) {
    config.jwksUrl = process.env.CLERK_JWKS_URL;
  }
  if (process.env.CLERK_AUDIENCE) {
    config.audience = process.env.CLERK_AUDIENCE;
  }
  return config;
}

// Request ID Middleware
app.use("*", async (context, next) => {
  const requestId = crypto.randomUUID();
  context.header(requestIdHeader, requestId);
  await next();
});

// Secure Headers (CSP) Middleware
app.use("*", secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'none'"],
    frameAncestors: ["'none'"],
  },
  crossOriginResourcePolicy: "cross-origin"
}));

// CORS Middleware
app.use("*", cors({
  origin: (origin) => {
    if (process.env.NODE_ENV !== "production") {
      // For public preview hosts, the Vorflux proxy already injects
      // Access-Control-Allow-Origin: *. If we also emit an origin header, the browser
      // sees duplicate CORS headers and blocks the response. Omit our header for those
      // hosts and let the proxy handle it. For localhost and other dev origins, emit the
      // concrete origin so local testing works without the proxy.
      if (origin.includes(".preview.us1.vorflux.com")) return undefined;
      return origin;
    }
    const allowed = process.env.ALLOWED_ORIGINS?.split(",") ?? [];
    return allowed.includes(origin) ? origin : null;
  },
  allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
  exposeHeaders: ["X-Request-Id"],
  credentials: true,
}));

// Helper to look up or provision user & default agent
async function getOrCreateAgentForUser(userId: string): Promise<SmritiAgent> {
  const agentList = await db.select().from(agents).where(eq(agents.ownerId, userId));
  if (agentList.length > 0) {
    const agentRecord = agentList[0]!;
    const modelRecord = (await db.select().from(modelConfigs).where(eq(modelConfigs.agentId, agentRecord.id)))[0];
    const memoryRecord = (await db.select().from(memoryConfigs).where(eq(memoryConfigs.agentId, agentRecord.id)))[0];
    const policyRecord = (await db.select().from(tokenPolicies).where(eq(tokenPolicies.agentId, agentRecord.id)))[0];
    const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";

    let systemPrompt = "Respond as Smriti. Be concise, direct, and transparent about runtime state.";
    try {
      systemPrompt = await decryptForUser({
        masterSecret,
        userId,
        payload: parseEncryptedPayload(agentRecord.encryptedSystemPrompt)
      });
    } catch {}

    let providerRef = "dev-openai-compatible";
    try {
      if (modelRecord && modelRecord.encryptedProviderRef) {
        providerRef = await decryptForUser({
          masterSecret,
          userId,
          payload: parseEncryptedPayload(modelRecord.encryptedProviderRef)
        });
      }
    } catch {}

    return {
      id: agentRecord.id,
      ownerId: userId,
      name: agentRecord.name,
      systemPrompt,
      modelConfig: {
        tier: modelRecord?.tier ?? "balanced",
        providerRef,
        temperature: modelRecord?.temperature ?? 0.2,
        topP: modelRecord?.topP ?? 1,
        maxTokens: modelRecord?.maxTokens ?? 1024
      },
      skills: [{ skillId: "skill:concise-responder", enabled: true, priority: 0, config: {} }],
      memoryConfig: {
        enabled: memoryRecord?.enabled ?? true,
        episodicTtlDays: memoryRecord?.episodicTtlDays ?? 30,
        semanticTtlDays: memoryRecord?.semanticTtlDays ?? null,
        skillTtlDays: memoryRecord?.skillTtlDays ?? null,
        autoMemoryThreshold: memoryRecord?.autoMemoryThreshold ?? 0.4,
        incognitoByDefault: memoryRecord?.incognitoByDefault ?? false
      },
      tokenPolicy: {
        hardLimit: policyRecord?.hardLimit ?? 8192,
        responseReserve: policyRecord?.responseReserve ?? 1024,
        memoryBudget: policyRecord?.memoryBudget ?? 1500,
        skillBudget: policyRecord?.skillBudget ?? 1000,
        compressionThreshold: policyRecord?.compressionThreshold ?? 0.85,
        strategy: (policyRecord?.strategy ?? "balanced") as any
      },
      toolBindings: [],
      visibility: agentRecord.visibility,
      isUniversal: agentRecord.isUniversal
    };
  }

  // Provision new user resources
  const agentId = userId === DEV_USER_ID ? DEV_AGENT_ID : crypto.randomUUID();
  const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";
  const defaultPrompt = "Respond as Smriti. Be concise, direct, and transparent about runtime state.";

  const encryptedPrompt = serializeEncryptedPayload(
    await encryptForUser({ masterSecret, userId, plaintext: defaultPrompt })
  );
  const encryptedProvider = serializeEncryptedPayload(
    await encryptForUser({ masterSecret, userId, plaintext: "dev-openai-compatible" })
  );

  await db.insert(agents).values({
    id: agentId,
    ownerId: userId,
    name: "Smriti",
    encryptedSystemPrompt: encryptedPrompt,
    visibility: "private",
    isUniversal: false,
    createdAt: new Date(),
    updatedAt: new Date()
  });

  await db.insert(modelConfigs).values({
    id: crypto.randomUUID(),
    agentId,
    tier: "balanced",
    encryptedProviderRef: encryptedProvider,
    temperature: 0.2,
    topP: 1,
    maxTokens: 1024,
    createdAt: new Date(),
    updatedAt: new Date()
  });

  await db.insert(memoryConfigs).values({
    id: crypto.randomUUID(),
    agentId,
    enabled: true,
    episodicTtlDays: 30,
    createdAt: new Date(),
    updatedAt: new Date()
  });

  await db.insert(tokenPolicies).values({
    id: crypto.randomUUID(),
    agentId,
    hardLimit: 8192,
    responseReserve: 1024,
    memoryBudget: 1500,
    skillBudget: 1000,
    compressionThreshold: 0.85,
    strategy: "balanced",
    createdAt: new Date(),
    updatedAt: new Date()
  });

  return {
    id: agentId,
    ownerId: userId,
    name: "Smriti",
    systemPrompt: defaultPrompt,
    modelConfig: {
      tier: "balanced",
      providerRef: "dev-openai-compatible",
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
}

// Authentication & Identity Resolution Middleware
app.use("/api/*", async (context, next) => {
  if (context.req.method === "OPTIONS" || context.req.path === "/api/auth/session") {
    await next();
    return;
  }

  const authHeader = context.req.header("Authorization");
  let token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.substring(7) : null;

  const clerkConfig = getClerkConfig();

  let userId: string | undefined;

  if (token && !token.includes(".")) {
    // Session token authentication
    const tokenHash = await hashSessionToken(token);
    const sessionList = await db.select().from(internalSessions).where(eq(internalSessions.tokenHash, tokenHash));
    const session = sessionList[0];
    if (session && session.status === "active" && session.expiresAt.getTime() > Date.now()) {
      userId = session.userId;
    } else if (process.env.NODE_ENV !== "production") {
      // Dev/preview: an unknown dotless bearer token (e.g., injected by a preview proxy) is not
      // treated as a valid session. Fall through to identity resolution so local/preview testing
      // can still use the dev fallback or a valid Clerk JWT.
      token = null;
    } else {
      return context.json({ error: { code: "UNAUTHORIZED", message: "Session token is invalid or expired." } }, 401);
    }
  }

  if (userId === undefined) {
    // Clerk / JWT authentication, or dev fallback when no token is present
    try {
      const identity = await verifyIdentity(token, clerkConfig);
      let userList = await db.select().from(users).where(eq(users.clerkUserId, identity.subject));
      let user = userList[0];
      if (!user) {
        const newUserId = identity.subject === DEV_USER_ID ? DEV_USER_ID : crypto.randomUUID();
        const existingById = newUserId === DEV_USER_ID
          ? await db.select().from(users).where(eq(users.id, newUserId))
          : [];
        user = existingById[0];
        if (!user) {
          const [inserted] = await db.insert(users).values({
            id: newUserId,
            clerkUserId: identity.subject,
            isOwner: identity.subject === DEV_USER_ID || identity.subject === process.env.OWNER_USER_ID,
            createdAt: new Date(),
            updatedAt: new Date()
          }).returning();
          user = inserted!;
        }
      }
      userId = user.id;
    } catch (err) {
      return context.json({ error: { code: "UNAUTHORIZED", message: String(err) } }, 401);
    }
  }

  const agent = await getOrCreateAgentForUser(userId);
  context.set("userId", userId);
  context.set("agent", agent);

  await next();
});

// Redis-backed Token-Bucket Rate Limiter Middleware
app.use("/api/*", async (context, next) => {
  if (context.req.method === "OPTIONS" || context.req.path === "/api/auth/session") {
    await next();
    return;
  }

  const userId = context.get("userId");
  if (!userId) {
    await next();
    return;
  }

  if (cache) {
    const path = context.req.path;
    const maxTokens = 60; 
    const refillRate = 1; // 1 token/sec = 60/min
    
    try {
      const limit = await cache.checkRateLimit(userId, path, maxTokens, refillRate);
      context.header("X-RateLimit-Limit", String(maxTokens));
      context.header("X-RateLimit-Remaining", String(limit.remaining));
      context.header("X-RateLimit-Reset", String(Math.ceil((limit.resetMs - Date.now()) / 1000)));

      if (!limit.allowed) {
        return context.json(
          {
            error: {
              code: "RATE_LIMIT_EXCEEDED",
              message: "Too many requests. Please try again later."
            }
          },
          429
        );
      }
    } catch (err) {
      console.error("Rate limiting check failed:", err);
    }
  }

  await next();
});

// API Routes
app.post("/api/agent/query", async (context) => {
  const jsonBody = await context.req.json().catch(() => ({}));
  const parseResult = QuerySchema.safeParse(jsonBody);

  if (!parseResult.success) {
    return context.json({ error: { code: "INVALID_REQUEST", message: parseResult.error.message } }, 400);
  }

  return streamSSE(context, async (stream) => {
    const requestId = context.res.headers.get(requestIdHeader) ?? crypto.randomUUID();
    await new SmritiPipeline().run(
      {
        requestId,
        userId: context.get("userId"),
        message: parseResult.data.message,
        agent: context.get("agent"),
        timestamp: new Date().toISOString()
      },
      async (event) => {
        await stream.writeSSE({
          event: event.event,
          data: JSON.stringify(event.data)
        });
      }
    );
  });
});

app.get("/api/agent/status", (context) => {
  const agent = context.get("agent");
  return context.json({
    agent: agent.name,
    status: "active",
    memory: agent.memoryConfig.enabled ? "online" : "offline",
    skills: agent.skills.map((s) => s.skillId)
  });
});

app.patch("/api/agent/config", async (context) => {
  return context.json({ success: true });
});

app.get("/api/memory", async (context) => {
  try {
    const records = await db.select().from(memories).where(eq(memories.userId, context.get("userId")));
    const decryptedRecords = [];
    const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";

    for (const record of records) {
      try {
        const plaintext = await decryptForUser({
          masterSecret,
          userId: context.get("userId"),
          payload: parseEncryptedPayload(record.encryptedPayload)
        });
        const payload = JSON.parse(plaintext) as { text?: string };
        decryptedRecords.push({
          id: record.id,
          type: record.type,
          skillTag: record.skillTag,
          importanceScore: record.importanceScore,
          createdAt: record.createdAt,
          content: payload.text ?? plaintext
        });
      } catch {
        decryptedRecords.push({
          id: record.id,
          type: record.type,
          skillTag: record.skillTag,
          importanceScore: record.importanceScore,
          createdAt: record.createdAt,
          content: "[decryption error]"
        });
      }
    }
    return context.json({ memories: decryptedRecords });
  } catch (err) {
    return context.json({ memories: [] });
  }
});

app.delete("/api/memory/:id", async (context) => {
  try {
    const id = context.req.param("id");
    await db.delete(memories).where(and(eq(memories.id, id), eq(memories.userId, context.get("userId"))));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/memory/search", async (context) => {
  return context.json({ matches: [] });
});

app.post("/api/memory/export", async (context) => {
  try {
    const records = await db.select().from(memories).where(eq(memories.userId, context.get("userId")));
    return context.json({ memories: records });
  } catch (err) {
    return context.json({ memories: [] });
  }
});

app.get("/api/skills", async (context) => {
  const { builtInSkills } = await import("@smriti/skills");
  const allSkills = [...builtInSkills].map((s) => ({ ...s, author: "system" as const, enabled: true }));
  try {
    const custom = await db.select().from(skills).where(
      or(
        eq(skills.author, "system"),
        eq(skills.ownerId, context.get("userId"))
      )
    );
    for (const c of custom) {
      if (!allSkills.some((s) => s.id === c.id)) {
        allSkills.push({
          id: c.id,
          name: c.name,
          version: c.version,
          description: c.description,
          triggerConditions: (c.schema as any).triggerConditions ?? [],
          contextInjection: (c.schema as any).contextInjection ?? {},
          tokenCost: c.tokenCost,
          memoryTags: (c.schema as any).memoryTags ?? [],
          toolDependencies: (c.schema as any).toolDependencies ?? [],
          conflictsWith: (c.schema as any).conflictsWith ?? [],
          author: c.author === "system" ? "system" : "user",
          enabled: true
        } as any);
      }
    }
  } catch {}
  return context.json({ skills: allSkills });
});

app.post("/api/skills", async (context) => {
  const jsonBody = await context.req.json().catch(() => ({}));
  const parseResult = CreateSkillSchema.safeParse(jsonBody);

  if (!parseResult.success) {
    return context.json({ error: { code: "INVALID_REQUEST", message: parseResult.error.message } }, 400);
  }

  try {
    const body = parseResult.data;
    const skillId = `skill:${crypto.randomUUID()}`;
    await db.insert(skills).values({
      id: skillId,
      ownerId: context.get("userId"),
      name: body.name,
      version: body.version,
      description: body.description,
      author: "user",
      schema: {
        triggerConditions: body.triggerConditions,
        contextInjection: body.contextInjection,
        memoryTags: body.memoryTags,
        toolDependencies: body.toolDependencies,
        conflictsWith: body.conflictsWith
      },
      tokenCost: body.tokenCost,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    return context.json({ id: skillId, success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.patch("/api/skills/:id/toggle", async (context) => {
  const id = context.req.param("id");
  const jsonBody = await context.req.json().catch(() => ({}));
  const parseResult = ToggleSkillSchema.safeParse(jsonBody);

  if (!parseResult.success) {
    return context.json({ error: { code: "INVALID_REQUEST", message: parseResult.error.message } }, 400);
  }

  try {
    const { enabled } = parseResult.data;
    const agentId = context.get("agent").id;

    const existing = await db
      .select()
      .from(skillBindings)
      .where(and(eq(skillBindings.agentId, agentId), eq(skillBindings.skillId, id)));

    if (existing.length > 0) {
      await db
        .update(skillBindings)
        .set({ enabled, updatedAt: new Date() })
        .where(and(eq(skillBindings.agentId, agentId), eq(skillBindings.skillId, id)));
    } else {
      await db.insert(skillBindings).values({
        agentId,
        skillId: id,
        enabled,
        priority: 0,
        config: {},
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }

    return context.json({ success: true, enabled });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.delete("/api/skills/:id", async (context) => {
  try {
    const id = context.req.param("id");
    await db.delete(skills).where(and(eq(skills.id, id), eq(skills.ownerId, context.get("userId"))));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/tools", async (context) => {
  try {
    const records = await db.select().from(toolBindings).where(eq(toolBindings.agentId, context.get("agent").id));
    return context.json({ tools: records });
  } catch {
    return context.json({ tools: [] });
  }
});

app.post("/api/tools/mcp", async (context) => {
  const jsonBody = await context.req.json().catch(() => ({}));
  const parseResult = CreateMcpToolSchema.safeParse(jsonBody);

  if (!parseResult.success) {
    return context.json({ error: { code: "INVALID_REQUEST", message: parseResult.error.message } }, 400);
  }

  try {
    const body = parseResult.data;
    const id = crypto.randomUUID();
    await db.insert(toolBindings).values({
      id,
      agentId: context.get("agent").id,
      name: body.name,
      source: "mcp",
      enabled: true,
      capabilityManifest: { url: body.url },
      createdAt: new Date(),
      updatedAt: new Date()
    });

    return context.json({ success: true, id, mcp: body });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.delete("/api/tools/mcp/:id", async (context) => {
  try {
    const id = context.req.param("id");
    await db.delete(toolBindings).where(and(eq(toolBindings.id, id), eq(toolBindings.agentId, context.get("agent").id)));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

app.get("/api/logs", async (context) => {
  try {
    const records = await db.select().from(auditLogs).where(eq(auditLogs.userId, context.get("userId")));
    return context.json({ logs: records });
  } catch (err) {
    return context.json({ logs: [] });
  }
});

app.get("/api/logs/:requestId", async (context) => {
  try {
    const requestId = context.req.param("requestId");
    const records = await db.select().from(auditLogs).where(
      and(
        eq(auditLogs.requestId, requestId),
        eq(auditLogs.userId, context.get("userId"))
      )
    );
    return context.json({ log: records[0] ?? null });
  } catch (err) {
    return context.json({ log: null });
  }
});

app.get("/api/settings", async (context) => {
  try {
    const agentId = context.get("agent").id;
    const agentList = await db.select().from(agents).where(eq(agents.id, agentId));
    if (agentList.length === 0) {
      return context.json({
        agentName: "Smriti",
        tier: "balanced",
        temperature: 0.2,
        memoryEnabled: true,
        hardLimit: 8192,
        compressionStrategy: "balanced"
      });
    }

    const agent = agentList[0]!;
    const modelList = await db.select().from(modelConfigs).where(eq(modelConfigs.agentId, agentId));
    const memoryList = await db.select().from(memoryConfigs).where(eq(memoryConfigs.agentId, agentId));
    const policyList = await db.select().from(tokenPolicies).where(eq(tokenPolicies.agentId, agentId));

    const model = modelList[0];
    const memory = memoryList[0];
    const policy = policyList[0];

    return context.json({
      agentName: agent.name,
      tier: model?.tier ?? "balanced",
      temperature: model?.temperature ?? 0.2,
      memoryEnabled: memory?.enabled ?? true,
      hardLimit: policy?.hardLimit ?? 8192,
      compressionStrategy: policy?.strategy ?? "balanced"
    });
  } catch {
    return context.json({
      agentName: "Smriti",
      tier: "balanced",
      temperature: 0.2,
      memoryEnabled: true,
      hardLimit: 8192,
      compressionStrategy: "balanced"
    });
  }
});

app.patch("/api/settings", async (context) => {
  const jsonBody = await context.req.json().catch(() => ({}));
  const parseResult = UpdateSettingsSchema.safeParse(jsonBody);

  if (!parseResult.success) {
    return context.json({ error: { code: "INVALID_REQUEST", message: parseResult.error.message } }, 400);
  }

  try {
    const body = parseResult.data;
    const agentId = context.get("agent").id;

    if (typeof body.agentName === "string" && body.agentName.trim().length > 0) {
      await db.update(agents)
        .set({ name: body.agentName, updatedAt: new Date() })
        .where(eq(agents.id, agentId));
    }

    if (body.tier !== undefined || body.temperature !== undefined) {
      const updateData: any = { updatedAt: new Date() };
      if (body.tier !== undefined) updateData.tier = body.tier;
      if (body.temperature !== undefined) updateData.temperature = body.temperature;
      
      await db.update(modelConfigs)
        .set(updateData)
        .where(eq(modelConfigs.agentId, agentId));
    }

    if (body.memoryEnabled !== undefined) {
      await db.update(memoryConfigs)
        .set({ enabled: body.memoryEnabled === true, updatedAt: new Date() })
        .where(eq(memoryConfigs.agentId, agentId));
    }

    if (body.hardLimit !== undefined || body.compressionStrategy !== undefined) {
      const updateData: any = { updatedAt: new Date() };
      if (body.hardLimit !== undefined) updateData.hardLimit = body.hardLimit;
      if (body.compressionStrategy !== undefined) updateData.strategy = body.compressionStrategy;

      await db.update(tokenPolicies)
        .set(updateData)
        .where(eq(tokenPolicies.agentId, agentId));
    }

    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

// Session Token Exchange Endpoint (Clerk JWT -> Short-lived internal session)
app.post("/api/auth/session", async (context) => {
  const authHeader = context.req.header("Authorization");
  const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.substring(7) : null;

  if (!token) {
    return context.json({ error: { code: "UNAUTHORIZED", message: "Clerk JWT is required for session exchange." } }, 401);
  }

  const clerkConfig = getClerkConfig();

  try {
    const identity = await verifyIdentity(token, clerkConfig);
    let userList = await db.select().from(users).where(eq(users.clerkUserId, identity.subject));
    let user = userList[0];
    if (!user) {
      const newUserId = identity.subject === DEV_USER_ID ? DEV_USER_ID : crypto.randomUUID();
      const existingById = newUserId === DEV_USER_ID
        ? await db.select().from(users).where(eq(users.id, newUserId))
        : [];
      user = existingById[0];
      if (!user) {
        const [inserted] = await db.insert(users).values({
          id: newUserId,
          clerkUserId: identity.subject,
          isOwner: identity.subject === DEV_USER_ID || identity.subject === process.env.OWNER_USER_ID,
          createdAt: new Date(),
          updatedAt: new Date()
        }).returning();
        user = inserted!;
      }
    }

    const sessionToken = await createInternalSessionToken();
    await db.insert(internalSessions).values({
      id: crypto.randomUUID(),
      userId: user.id,
      tokenHash: sessionToken.tokenHash,
      status: "active",
      expiresAt: sessionToken.expiresAt,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    return context.json({ token: sessionToken.token, expiresAt: sessionToken.expiresAt.toISOString() });
  } catch (err) {
    return context.json({ error: { code: "UNAUTHORIZED", message: String(err) } }, 401);
  }
});

// Session Token Revocation Endpoint
app.delete("/api/auth/session", async (context) => {
  const authHeader = context.req.header("Authorization");
  const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.substring(7) : null;

  if (!token) {
    return context.json({ success: false, error: "No session token provided" }, 400);
  }

  try {
    const tokenHash = await hashSessionToken(token);
    await db.update(internalSessions)
      .set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() })
      .where(eq(internalSessions.tokenHash, tokenHash));
    return context.json({ success: true });
  } catch (err) {
    return context.json({ success: false, error: String(err) }, 500);
  }
});

export default app;
