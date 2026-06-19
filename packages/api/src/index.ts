import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { SmritiPipeline, type PipelineEvent, type SmritiAgent } from "@smriti/core";

const requestIdHeader = "X-Request-Id";

export const app = new Hono();

app.use("*", async (context, next) => {
  const requestId = crypto.randomUUID();
  context.header(requestIdHeader, requestId);
  await next();
});

app.post("/api/agent/query", async (context) => {
  const body = await readQueryBody(context);

  if (!body.ok) {
    return context.json({ error: { code: "INVALID_REQUEST", message: body.message } }, 400);
  }

  return streamSSE(context, async (stream) => {
    const requestId = context.res.headers.get(requestIdHeader) ?? crypto.randomUUID();
    const result = await new SmritiPipeline().run({
      requestId,
      userId: "dev-user",
      message: body.message,
      agent: createDevAgent(),
      timestamp: new Date().toISOString()
    });

    for (const event of result.emittedEvents) {
      await stream.writeSSE({
        event: event.event,
        data: JSON.stringify(event.data)
      });
    }
  });
});

app.get("/api/agent/status", (context) => {
  return context.json({
    agent: "Smriti",
    status: "scaffolded",
    memory: "offline",
    skills: ["skill:concise-responder"]
  });
});

app.patch("/api/agent/config", notImplemented);
app.get("/api/memory", notImplemented);
app.delete("/api/memory/:id", notImplemented);
app.get("/api/memory/search", notImplemented);
app.post("/api/memory/export", notImplemented);
app.get("/api/skills", notImplemented);
app.post("/api/skills", notImplemented);
app.patch("/api/skills/:id/toggle", notImplemented);
app.delete("/api/skills/:id", notImplemented);
app.get("/api/tools", notImplemented);
app.post("/api/tools/mcp", notImplemented);
app.delete("/api/tools/mcp/:id", notImplemented);
app.get("/api/logs", notImplemented);
app.get("/api/logs/:requestId", notImplemented);
app.get("/api/settings", notImplemented);
app.patch("/api/settings", notImplemented);
app.post("/api/auth/session", notImplemented);
app.delete("/api/auth/session", notImplemented);

type QueryBodyResult = { ok: true; message: string } | { ok: false; message: string };

async function readQueryBody(context: Context): Promise<QueryBodyResult> {
  let value: unknown;

  try {
    value = await context.req.json();
  } catch {
    return { ok: false, message: "Request body must be valid JSON." };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }

  const message = (value as { message?: unknown }).message;

  if (typeof message !== "string" || message.trim().length === 0) {
    return { ok: false, message: "Request body must include a non-empty message string." };
  }

  return { ok: true, message };
}

function createDevAgent(): SmritiAgent {
  return {
    id: "dev-agent",
    ownerId: "dev-user",
    name: "Smriti",
    systemPrompt: "Respond as Smriti. Be concise, direct, and transparent about runtime state.",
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

function notImplemented(context: Context) {
  return context.json(
    {
      error: {
        code: "NOT_IMPLEMENTED",
        message: "This endpoint is scaffolded and intentionally returns 501 until its subsystem is implemented."
      }
    },
    501
  );
}
