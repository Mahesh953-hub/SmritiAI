export interface TokenPolicy {
  hardLimit: number;
  responseReserve: number;
  memoryBudget: number;
  skillBudget: number;
  compressionThreshold: number;
  strategy: "aggressive" | "balanced" | "conservative";
}
