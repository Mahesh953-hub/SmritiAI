import type { VectorMemoryMatch, VectorMemoryPoint, VectorMemorySearchRequest } from "./types.js";

export interface QdrantMemoryConfig {
  url: string;
  apiKey?: string;
  collection: string;
  fetcher?: typeof fetch;
}

interface QdrantSearchResponse {
  result?: Array<{
    score: number;
    payload?: Partial<Record<keyof Omit<VectorMemoryPoint, "vector">, unknown>>;
  }>;
}

export class QdrantMemoryClient {
  private readonly fetcher: typeof fetch;

  constructor(private readonly config: QdrantMemoryConfig) {
    this.fetcher = config.fetcher ?? fetch;
  }

  async bootstrap(vectorSize = 1536): Promise<void> {
    const checkResponse = await this.request(`/collections/${this.config.collection}`, {
      method: "GET"
    });
    if (checkResponse.ok) {
      return;
    }

    const response = await this.request(`/collections/${this.config.collection}`, {
      method: "PUT",
      body: JSON.stringify({
        vectors: {
          size: vectorSize,
          distance: "Cosine"
        }
      })
    });

    if (!response.ok) {
      throw new Error(`Qdrant collection creation failed with status ${response.status}.`);
    }
  }

  async upsert(point: VectorMemoryPoint): Promise<void> {
    const response = await this.request(`/collections/${this.config.collection}/points?wait=true`, {
      method: "PUT",
      body: JSON.stringify({
        points: [
          {
            id: point.memoryId,
            vector: point.vector,
            payload: toPayload(point)
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`Qdrant upsert failed with status ${response.status}.`);
    }
  }

  async search(request: VectorMemorySearchRequest): Promise<VectorMemoryMatch[]> {
    const response = await this.request(`/collections/${this.config.collection}/points/search`, {
      method: "POST",
      body: JSON.stringify({
        vector: request.vector,
        limit: request.limit,
        score_threshold: request.minScore,
        filter: {
          must: [
            { key: "userId", match: { value: request.userId } },
            { key: "agentId", match: { value: request.agentId } }
          ]
        },
        with_payload: true,
        with_vector: false
      })
    });

    if (!response.ok) {
      throw new Error(`Qdrant search failed with status ${response.status}.`);
    }

    const payload = (await response.json()) as QdrantSearchResponse;
    return (payload.result ?? []).map((match) => toMatch(match.score, match.payload ?? {}));
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    return this.fetcher(`${trimTrailingSlash(this.config.url)}${path}`, {
      ...init,
      headers: {
        ...(this.config.apiKey === undefined ? {} : { "api-key": this.config.apiKey }),
        "Content-Type": "application/json",
        ...init.headers
      }
    });
  }
}

function toPayload(point: VectorMemoryPoint): Omit<VectorMemoryPoint, "vector"> {
  return {
    userId: point.userId,
    agentId: point.agentId,
    memoryId: point.memoryId,
    type: point.type,
    ...(point.skillTag === undefined ? {} : { skillTag: point.skillTag }),
    importanceScore: point.importanceScore,
    createdAt: point.createdAt
  };
}

function toMatch(score: number, payload: Partial<Record<keyof Omit<VectorMemoryPoint, "vector">, unknown>>): VectorMemoryMatch {
  const userId = requireString(payload.userId, "userId");
  const agentId = requireString(payload.agentId, "agentId");
  const memoryId = requireString(payload.memoryId, "memoryId");
  const type = requireString(payload.type, "type") as VectorMemoryMatch["type"];
  const importanceScore = requireNumber(payload.importanceScore, "importanceScore");
  const createdAt = requireString(payload.createdAt, "createdAt");
  const skillTag = typeof payload.skillTag === "string" ? payload.skillTag : undefined;

  return {
    userId,
    agentId,
    memoryId,
    type,
    ...(skillTag === undefined ? {} : { skillTag }),
    importanceScore,
    createdAt,
    score
  };
}

function requireString(value: unknown, key: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Qdrant payload is missing ${key}.`);
  }

  return value;
}

function requireNumber(value: unknown, key: string): number {
  if (typeof value !== "number") {
    throw new Error(`Qdrant payload is missing ${key}.`);
  }

  return value;
}

function trimTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
