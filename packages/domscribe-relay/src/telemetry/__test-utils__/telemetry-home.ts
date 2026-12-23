/**
 * Turns telemetry on for code that reads the real environment, with its state
 * in a temporary directory.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { vi } from 'vitest';

import { TelemetryStore } from '../store.js';

/** Every variable that could turn telemetry off, for example in our own CI. */
const OFF_VARIABLES = [
  'DOMSCRIBE_TELEMETRY',
  'DO_NOT_TRACK',
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'BUILDKITE',
  'CIRCLECI',
  'JENKINS_URL',
  'TF_BUILD',
  'TEAMCITY_VERSION',
  'CODEBUILD_BUILD_ID',
  'VERCEL',
  'NETLIFY',
];

export function createTelemetryHome() {
  const root = mkdtempSync(path.join(tmpdir(), 'domscribe-home-'));
  vi.stubEnv('XDG_CONFIG_HOME', root);
  for (const name of OFF_VARIABLES) vi.stubEnv(name, '');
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
