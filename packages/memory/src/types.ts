export type MemoryType = "episodic" | "semantic" | "working" | "skill";

export interface VectorMemoryMetadata {
  userId: string;
  agentId: string;
  memoryId: string;
  type: MemoryType;
  skillTag?: string;
  importanceScore: number;
  createdAt: string;
}

export interface VectorMemoryPoint extends VectorMemoryMetadata {
  vector: number[];
}

export interface VectorMemoryMatch extends VectorMemoryMetadata {
  score: number;
}

export interface VectorMemorySearchRequest {
  userId: string;
  agentId: string;
  vector: number[];
  limit: number;
  minScore?: number;
}
