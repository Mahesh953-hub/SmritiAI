import { Hono } from "hono";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

const requestIdHeader = "X-Request-Id";

export const app = new Hono();

app.use("*", async (context, next) => {
  const requestId = crypto.randomUUID();
  context.header(requestIdHeader, requestId);
  await next();
});

app.post("/api/agent/query", (context) => {
  return streamSSE(context, async (stream) => {
    const requestId = context.res.headers.get(requestIdHeader) ?? crypto.randomUUID();
    await stream.writeSSE({
      event: "pipeline_start",
      data: JSON.stringify({ requestId, timestamp: new Date().toISOString() })
    });
    await stream.writeSSE({
      event: "error",
      data: JSON.stringify({
        code: "PIPELINE_CORRUPTED",
        message: "The Smriti runtime is scaffolded, but model execution is not implemented yet."
      })
    });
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
