import type { Skill } from "@smriti/skill-types";

export const builtInSkills = [
  {
    id: "skill:concise-responder",
    name: "Concise Responder",
    version: "1.0.0",
    description: "Shapes responses to be direct, minimal, and free of filler.",
    triggerConditions: [{ kind: "manual", value: "default" }],
    contextInjection: {
      stage: "PromptAssembler",
      payload: { responseStyle: "concise", prohibitFiller: true }
    },
    tokenCost: 120,
    memoryTags: ["tone"],
    toolDependencies: [],
    conflictsWith: [],
    author: "system"
  },
  {
    id: "skill:code-assistant",
    name: "Code Assistant",
    version: "1.0.0",
    description: "Activates for implementation, debugging, and codebase work.",
    triggerConditions: [
      { kind: "intent", value: "task" },
      { kind: "keyword", value: "code" },
      { kind: "keyword", value: "implement" },
      { kind: "keyword", value: "fix" }
    ],
    contextInjection: {
      stage: "PromptAssembler",
      payload: { preferCodeBlocks: true, trackStack: true }
    },
    tokenCost: 220,
    memoryTags: ["stack", "code-style"],
    toolDependencies: [],
    conflictsWith: [],
    author: "system"
  },
  {
    id: "skill:web-search",
    name: "Web Search",
    version: "1.0.0",
    description: "Activates for current or externally changing information.",
    triggerConditions: [
      { kind: "keyword", value: "latest" },
      { kind: "keyword", value: "current" },
      { kind: "keyword", value: "today" },
      { kind: "keyword", value: "search" }
    ],
    contextInjection: {
      stage: "SkillResolver",
      payload: { requiresFreshSources: true }
    },
    tokenCost: 180,
    memoryTags: ["source-preference"],
    toolDependencies: ["web_search"],
    conflictsWith: [],
    author: "system"
  },
  {
    id: "skill:memory-manager",
    name: "Memory Manager",
    version: "1.0.0",
    description: "Handles explicit remember, forget, and memory inspection requests.",
    triggerConditions: [{ kind: "intent", value: "memory-op" }],
    contextInjection: {
      stage: "SkillResolver",
      payload: { memoryOperation: true }
    },
    tokenCost: 160,
    memoryTags: ["memory-admin"],
    toolDependencies: [],
    conflictsWith: [],
    author: "system"
  },
  {
    id: "skill:task-decomposer",
    name: "Task Decomposer",
    version: "1.0.0",
    description: "Breaks complex tasks into ordered work and tracks progress.",
    triggerConditions: [{ kind: "intent", value: "task" }],
    contextInjection: {
      stage: "PromptAssembler",
      payload: { trackPlan: true }
    },
    tokenCost: 240,
    memoryTags: ["task-state"],
    toolDependencies: [],
    conflictsWith: [],
    author: "system"
  },
  {
    id: "skill:document-analyst",
    name: "Document Analyst",
    version: "1.0.0",
    description: "Handles attached files with chunking and citation-oriented analysis.",
    triggerConditions: [{ kind: "file", value: "attached" }],
    contextInjection: {
      stage: "PromptAssembler",
      payload: { documentChunking: true, citations: true }
    },
    tokenCost: 260,
    memoryTags: ["document"],
    toolDependencies: [],
    conflictsWith: [],
    author: "system"
  }
] satisfies Skill[];

export function getBuiltInSkill(id: string): Skill | undefined {
  return builtInSkills.find((skill) => skill.id === id);
}
