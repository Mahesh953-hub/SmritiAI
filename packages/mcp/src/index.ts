import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { SmritiPipeline, type SmritiAgent } from "@smriti/core";
import * as crypto from "crypto";

const DEV_USER_ID = "00000000-0000-0000-0000-000000000001";
const DEV_AGENT_ID = "00000000-0000-0000-0000-000000000002";

const server = new Server(
  {
    name: "smriti-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Define tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "query_agent",
        description: "Submit a query message to the Smriti AI agent and run the full 10-stage pipeline to get a completed response.",
        inputSchema: {
          type: "object",
          properties: {
            message: { type: "string", description: "The message query to ask the agent." },
          },
          required: ["message"],
        },
      },
      {
        name: "get_memory",
        description: "Retrieve episodic memories related to a user query.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query string to find matching semantic memories." },
          },
        },
      },
      {
        name: "write_memory",
        description: "Create and persist a new episodic memory record.",
        inputSchema: {
          type: "object",
          properties: {
            text: { type: "string", description: "Text content of the memory fragment to write." },
            importance: { type: "number", description: "Importance score threshold (0.0 to 1.0)." },
          },
          required: ["text", "importance"],
        },
      },
      {
        name: "get_token_budget",
        description: "Check the active token budget limits and usage metrics.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
    ],
  };
});

// Call tools
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === "query_agent") {
    try {
      const message = String(args?.message ?? "");
      const result = await new SmritiPipeline().run({
        requestId: crypto.randomUUID(),
        userId: DEV_USER_ID,
        message,
        agent: createDevAgent(),
        timestamp: new Date().toISOString()
      });
      return {
        content: [
          {
            type: "text",
            text: result.responseText
          }
        ]
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Pipeline run failed: ${String(err)}` }]
      };
    }
  }

  if (name === "get_memory") {
    try {
      const { db, memories } = await import("@smriti/db");
      const { eq } = await import("drizzle-orm");
      
      const records = await db
        .select()
        .from(memories)
        .where(eq(memories.userId, DEV_USER_ID));
      
      const { decryptForUser, parseEncryptedPayload } = await import("@smriti/auth");
      const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";
      const results = [];

      for (const record of records) {
        try {
          const plaintext = await decryptForUser({
            masterSecret,
            userId: DEV_USER_ID,
            payload: parseEncryptedPayload(record.encryptedPayload)
          });
          const payload = JSON.parse(plaintext) as { text?: string };
          results.push({
            id: record.id,
            type: record.type,
            content: payload.text ?? plaintext
          });
        } catch {
          // ignore decryption failures for malformed test entries
        }
      }
      
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(results, null, 2)
          }
        ]
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to query memories: ${String(err)}` }]
      };
    }
  }

  if (name === "write_memory") {
    try {
      const text = String(args?.text ?? "");
      const importance = Number(args?.importance ?? 0.5);
      const { db, memories: memoriesTable } = await import("@smriti/db");
      const { encryptForUser, serializeEncryptedPayload } = await import("@smriti/auth");
      const masterSecret = process.env.MASTER_SECRET ?? "dev-master-secret";
      const memoryId = crypto.randomUUID();
      
      const encrypted = await encryptForUser({
        masterSecret,
        userId: DEV_USER_ID,
        plaintext: JSON.stringify({ text })
      });
      
      await db.insert(memoriesTable).values({
        id: memoryId,
        userId: DEV_USER_ID,
        agentId: DEV_AGENT_ID,
        type: "episodic",
        importanceScore: importance,
        encryptedPayload: serializeEncryptedPayload(encrypted),
        vectorId: memoryId,
        archived: false,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      
      return {
        content: [
          {
            type: "text",
            text: `Successfully wrote memory with ID: ${memoryId}`
          }
        ]
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to write memory: ${String(err)}` }]
      };
    }
  }

  if (name === "get_token_budget") {
    try {
      const agent = createDevAgent();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(agent.tokenPolicy, null, 2)
          }
        ]
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to fetch budget: ${String(err)}` }]
      };
    }
  }

  throw new Error(`Unknown tool: ${name}`);
});

function createDevAgent(): SmritiAgent {
  return {
    id: DEV_AGENT_ID,
    ownerId: DEV_USER_ID,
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

// Start stdio transport
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Smriti MCP Server running on stdio transport.");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
