/**
 * Map project and client names to the fixed values a report may contain.
 * @module @domscribe/relay/telemetry/detect
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { TELEMETRY_AGENTS, TELEMETRY_FRAMEWORKS } from '@domscribe/core';

type Framework = (typeof TELEMETRY_FRAMEWORKS)[number];
type Agent = (typeof TELEMETRY_AGENTS)[number];

/** Meta-frameworks come first because they also depend on their base. */
const FRAMEWORK_PACKAGES = ['next', 'nuxt', 'vue', 'react'] as const;

/** First match wins, so the order matters. */
const AGENT_MATCHES: readonly (readonly [string, Agent])[] = [
  ['cursor', 'cursor'],
  ['claude', 'claude-code'],
  ['codex', 'codex'],
  ['gemini', 'gemini'],
  ['kiro', 'kiro'],
  ['copilot', 'copilot'],
  ['visual studio code', 'copilot'],
];

/** Detect the framework from the workspace `package.json`. Never throws. */
export function detectFramework(workspaceRoot: string): Framework {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(workspaceRoot, 'package.json'), 'utf-8'),
    );
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    return FRAMEWORK_PACKAGES.find((name) => names.includes(name)) ?? 'other';
  } catch {
    return 'other';
  }
}

/** Map an MCP client name to a known agent. The name itself is never kept. */
export function detectAgent(clientName: string | undefined): Agent {
  const name = String(clientName ?? '').toLowerCase();
  return AGENT_MATCHES.find(([part]) => name.includes(part))?.[1] ?? 'other';
}
