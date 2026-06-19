#!/usr/bin/env node

const command = process.argv.slice(2).join(" ");

const scaffoldedCommands = new Set([
  "auth login",
  "auth logout",
  "query",
  "memory list",
  "memory search",
  "skills list",
  "skills add",
  "logs",
  "config"
]);

if (command.length === 0) {
  printHelp();
  process.exit(0);
}

const matched = [...scaffoldedCommands].find((candidate) => command === candidate || command.startsWith(`${candidate} `));

if (matched === undefined) {
  console.error(`Unknown smriti command: ${command}`);
  printHelp();
  process.exit(1);
}

console.log(`smriti ${matched} is scaffolded. API-backed implementation is pending.`);

function printHelp() {
  console.log(`SmritiAI CLI

Commands:
  smriti auth login
  smriti auth logout
  smriti query "..."
  smriti memory list
  smriti memory search "..."
  smriti skills list
  smriti skills add ./skill.json
  smriti logs
  smriti config`);
}
