import { describe, expect, it } from "vitest";
import { builtInSkills, resolveSkills } from "../index.js";
import type { SkillBinding } from "@smriti/skill-types";

const bindings: SkillBinding[] = builtInSkills.map((skill, index) => ({
  skillId: skill.id,
  enabled: true,
  priority: index,
  config: {}
}));

describe("resolveSkills", () => {
  it("keeps concise responder active by default", () => {
    const resolved = resolveSkills({
      skills: builtInSkills,
      bindings,
      intent: "question",
      message: "Hi",
      hasAttachedFiles: false,
      skillBudget: 1000
    });

    expect(resolved.active.map((skill) => skill.id)).toEqual(["skill:concise-responder"]);
  });

  it("activates code and task skills for task intent", () => {
    const resolved = resolveSkills({
      skills: builtInSkills,
      bindings,
      intent: "task",
      message: "Implement the API route",
      hasAttachedFiles: false,
      skillBudget: 1000
    });

    expect(resolved.active.map((skill) => skill.id)).toEqual([
      "skill:concise-responder",
      "skill:code-assistant",
      "skill:task-decomposer"
    ]);
  });

  it("deactivates low priority skills when the skill budget overflows", () => {
    const resolved = resolveSkills({
      skills: builtInSkills,
      bindings,
      intent: "task",
      message: "Implement with latest docs",
      hasAttachedFiles: true,
      skillBudget: 400
    });

    expect(resolved.tokenCost).toBeLessThanOrEqual(400);
    expect(resolved.deactivated.some((entry) => entry.reason === "token_budget")).toBe(true);
  });
});
