import { serve } from "@hono/node-server";
import { app } from "./index.js";

const port = Number(process.env.PORT ?? "8787");

if (process.env.QDRANT_URL) {
  try {
    const { QdrantMemoryClient } = await import("@smriti/memory");
    const client = new QdrantMemoryClient({
      url: process.env.QDRANT_URL,
      collection: "smriti-memories",
      ...(process.env.QDRANT_API_KEY ? { apiKey: process.env.QDRANT_API_KEY } : {})
    });
    console.log("Bootstrapping Qdrant memory collection...");
    await client.bootstrap();
    console.log("Qdrant memory collection bootstrapped successfully.");
  } catch (err) {
    console.error("Failed to bootstrap Qdrant memories collection:", err);
  }
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`SmritiAI API listening on http://localhost:${info.port}`);
});
