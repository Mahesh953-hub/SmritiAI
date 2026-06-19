import type { PipelineContext, Skill, SkillBinding } from "@smriti/core";

export interface ResolveSkillsInput {
  skills: Skill[];
  bindings: SkillBinding[];
  intent: PipelineContext["intent"];
  message: string;
  hasAttachedFiles: boolean;
  skillBudget: number;
}

export interface ResolvedSkills {
  active: Skill[];
  deactivated: Array<{ skill: Skill; reason: "disabled" | "not_triggered" | "conflict" | "token_budget" }>;
  tokenCost: number;
}

export function resolveSkills(input: ResolveSkillsInput): ResolvedSkills {
  const skillsById = new Map(input.skills.map((skill) => [skill.id, skill]));
  const orderedBindings = [...input.bindings].sort((left, right) => left.priority - right.priority);
  const active: Skill[] = [];
  const deactivated: ResolvedSkills["deactivated"] = [];

  for (const binding of orderedBindings) {
    const skill = skillsById.get(binding.skillId);

    if (skill === undefined) {
      continue;
    }

    if (!binding.enabled) {
      deactivated.push({ skill, reason: "disabled" });
      continue;
    }

    if (!isTriggered(skill, input)) {
      deactivated.push({ skill, reason: "not_triggered" });
      continue;
    }

    if (active.some((candidate) => candidate.conflictsWith.includes(skill.id) || skill.conflictsWith.includes(candidate.id))) {
      deactivated.push({ skill, reason: "conflict" });
      continue;
    }

    active.push(skill);
  }

  while (sumTokenCost(active) > input.skillBudget && active.length > 0) {
    const removed = active.pop();
    if (removed !== undefined) {
      deactivated.push({ skill: removed, reason: "token_budget" });
    }
  }

  return {
    active,
    deactivated,
    tokenCost: sumTokenCost(active)
  };
}

function isTriggered(skill: Skill, input: ResolveSkillsInput): boolean {
  const normalized = input.message.toLowerCase();

  return skill.triggerConditions.some((condition) => {
    if (condition.kind === "manual") {
      return condition.value === "default";
    }

    if (condition.kind === "intent") {
      return condition.value === input.intent;
    }

    if (condition.kind === "keyword") {
      return normalized.includes(condition.value.toLowerCase());
    }

    return input.hasAttachedFiles && condition.value === "attached";
  });
}

function sumTokenCost(skills: Skill[]): number {
  return skills.reduce((sum, skill) => sum + skill.tokenCost, 0);
}
