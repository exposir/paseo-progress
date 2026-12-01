#!/usr/bin/env node
import { runCommandArgs } from "./engine.ts";

async function main(): Promise<void> {
  const explicitAgent = process.env.PASEO_AGENT_ID?.trim();
  const terminalId = process.env.PASEO_TERMINAL_ID?.trim();
  const agentId = explicitAgent || (terminalId ? `term-${terminalId}` : undefined);

  const result = await runCommandArgs(process.argv.slice(2), {
    cwd: process.cwd(),
    workspaceId: process.env.PASEO_WORKSPACE_ID?.trim() || undefined,
    agentId,
  });
  if (result.text) {
    (result.ok ? process.stdout : process.stderr).write(`${result.text}\n`);
  }
  process.exit(result.ok ? 0 : 1);
}

void main();
