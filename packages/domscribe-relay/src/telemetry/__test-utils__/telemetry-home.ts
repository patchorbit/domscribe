/**
 * Turns telemetry on for code that reads the real environment, with its state
 * in a temporary directory.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { vi } from 'vitest';

import { TELEMETRY_OFF_VARIABLES } from '../settings.js';
import { TelemetryStore } from '../store.js';

export function createTelemetryHome() {
  const root = mkdtempSync(path.join(tmpdir(), 'domscribe-home-'));
  vi.stubEnv('XDG_CONFIG_HOME', root);
  for (const name of TELEMETRY_OFF_VARIABLES) vi.stubEnv(name, '');
  const configDir = path.join(root, 'domscribe');
  return {
    configDir,
    store: new TelemetryStore(configDir),
    /** Restores the environment and deletes the directory. */
    cleanup() {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
