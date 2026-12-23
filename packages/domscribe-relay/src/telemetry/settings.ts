/**
 * Decides whether telemetry is on, and why not. "Off" always wins.
 * @module @domscribe/relay/telemetry/settings
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PATHS } from '@domscribe/core';

import {
  defaultConfigDir,
  TelemetryStore,
  type TelemetryState,
} from './store.js';

export type OffReason =
  'env' | 'do-not-track' | 'ci' | 'project' | 'user' | 'unreadable';

export type TelemetryStatus = { on: true } | { on: false; reason: OffReason };

export interface TelemetryContext {
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  fetch?: typeof fetch;
  workspaceRoot?: string;
}

const CI_VARIABLES = [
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
] as const;

/** Every environment variable that can turn telemetry off. */
export const TELEMETRY_OFF_VARIABLES = [
  'DOMSCRIBE_TELEMETRY',
  'DO_NOT_TRACK',
  'CI',
  ...CI_VARIABLES,
] as const;

/** Whether telemetry is on for this process, and the first reason if not. */
export function getTelemetryStatus(
  ctx: TelemetryContext = {},
): TelemetryStatus {
  try {
    return resolveStatus(ctx, openStore(ctx).read());
  } catch {
    return { on: false, reason: 'unreadable' };
  }
}

/** @throws if the config directory cannot be determined */
export function openStore(ctx: TelemetryContext): TelemetryStore {
  return new TelemetryStore(
    ctx.configDir ?? defaultConfigDir(ctx.env ?? process.env),
  );
}

/** Status for a state that was already read. */
export function resolveStatus(
  ctx: TelemetryContext,
  state: TelemetryState | undefined,
): TelemetryStatus {
  const reason =
    environmentReason(ctx.env ?? process.env) ??
    projectReason(ctx.workspaceRoot) ??
    userReason(state);
  return reason ? { on: false, reason } : { on: true };
}

function environmentReason(env: NodeJS.ProcessEnv): OffReason | undefined {
  const setting = env['DOMSCRIBE_TELEMETRY']?.trim().toLowerCase() ?? '';
  if (['0', 'false', 'off'].includes(setting)) return 'env';
  if (isTruthy(env['DO_NOT_TRACK'])) return 'do-not-track';
  if (isTruthy(env['CI']) || CI_VARIABLES.some((name) => env[name])) {
    return 'ci';
  }
  return undefined;
}

function isTruthy(value: string | undefined): boolean {
  return !['', '0', 'false'].includes(value?.trim().toLowerCase() ?? '');
}

/**
 * Check the nearest `domscribe.config.json` at or above the workspace.
 * Only the `telemetry` key matters here, so other mistakes in the file
 * cannot hide an opt-out.
 */
function projectReason(
  workspaceRoot: string | undefined,
): OffReason | undefined {
  if (workspaceRoot === undefined) return undefined;
  try {
    const content = readNearestConfig(path.resolve(workspaceRoot));
    if (content === undefined) return undefined;

    const config: unknown = JSON.parse(content);
    if (typeof config !== 'object' || !config || Array.isArray(config)) {
      return 'unreadable';
    }
    const { telemetry } = config as { telemetry?: unknown };
    if (telemetry === false) return 'project';
    return telemetry === undefined || telemetry === true
      ? undefined
      : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** @throws if a config file exists but cannot be read */
function readNearestConfig(startDir: string): string | undefined {
  let dir = startDir;
  for (;;) {
    try {
      return readFileSync(path.join(dir, PATHS.CONFIG_JSON_FILE), 'utf-8');
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function userReason(state: TelemetryState | undefined): OffReason | undefined {
  if (!state) return 'unreadable';
  return state.enabled === false ? 'user' : undefined;
}
