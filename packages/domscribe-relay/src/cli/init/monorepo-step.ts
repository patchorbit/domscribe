/**
 * Monorepo detection and config file creation step.
 * @module @domscribe/relay/cli/init/monorepo-step
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as clack from '@clack/prompts';
import { PATHS } from '@domscribe/core';

import { findConfigFile, loadAppRoot } from '../config-loader.js';
import type { InitOptions } from './types.js';

/**
 * Result of the monorepo step.
 */
export interface MonorepoResult {
  /** Resolved absolute path to the app root (equals cwd for single-repo). */
  readonly appRoot: string;
}

type ExistingConfig =
  | { kind: 'none' }
  | { kind: 'readable'; config: Record<string, unknown> }
  | { kind: 'unusable' };

function readExistingConfig(configPath: string): ExistingConfig {
  if (!existsSync(configPath)) return { kind: 'none' };
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf-8'));
    if (typeof parsed !== 'object' || !parsed || Array.isArray(parsed)) {
      return { kind: 'unusable' };
    }
    return { kind: 'readable', config: parsed as Record<string, unknown> };
  } catch {
    return { kind: 'unusable' };
  }
}

/**
 * Write `appRoot` into `domscribe.config.json` at the given directory.
 * Every other key in an existing config is kept, with or without `--force`.
 * Idempotent: skips if the file already sets `appRoot` and `--force` is not
 * set. An unreadable or invalid file is never overwritten.
 */
function writeConfigIfNeeded(
  cwd: string,
  appRoot: string,
  options: InitOptions,
): void {
  const configPath = path.join(cwd, PATHS.CONFIG_JSON_FILE);
  const existing = readExistingConfig(configPath);

  if (existing.kind === 'unusable') {
    clack.log.error(
      `${PATHS.CONFIG_JSON_FILE} is not a valid JSON object, so it was left as it is. Please fix or delete it, then run init again.`,
    );
    process.exit(1);
    return;
  }

  const others = existing.kind === 'readable' ? existing.config : {};
  if (others['appRoot'] !== undefined && !options.force) {
    clack.log.info(`Config already exists: ${PATHS.CONFIG_JSON_FILE}`);
    return;
  }

  const content = JSON.stringify({ ...others, appRoot }, null, 2) + '\n';

  if (options.dryRun) {
    clack.log.info(`Would write ${PATHS.CONFIG_JSON_FILE}:\n${content.trim()}`);
    return;
  }

  writeFileSync(configPath, content, 'utf-8');
  clack.log.success(
    `${existing.kind === 'none' ? 'Created' : 'Updated'} ${PATHS.CONFIG_JSON_FILE}`,
  );
}

/**
 * Run the monorepo detection and config creation step.
 *
 * @returns The resolved app root — equals `cwd` for single-repo projects,
 *   or the subdirectory path for monorepos.
 */
export async function runMonorepoStep(
  options: InitOptions,
  cwd: string,
): Promise<MonorepoResult> {
  // Non-interactive: --app-root flag provided
  if (options.appRoot) {
    const resolved = path.resolve(cwd, options.appRoot);

    if (!existsSync(resolved)) {
      clack.log.error(`Directory not found: ${resolved}`);
      return process.exit(1) as never;
    }

    writeConfigIfNeeded(cwd, options.appRoot, options);
    return { appRoot: resolved };
  }

  // Config already exists — reuse it unless --force
  const existingConfig = findConfigFile(cwd);
  if (existingConfig && !options.force) {
    // A config without `appRoot` only holds other settings (e.g. telemetry),
    // so the app root is not set yet and is asked for below.
    const appRoot = loadAppRoot(existingConfig);
    if (appRoot !== undefined) {
      clack.log.info(`Using existing config: ${path.basename(existingConfig)}`);
      return { appRoot };
    }
  }

  // Interactive prompt
  const isMonorepo = await clack.confirm({
    message: 'Is this a monorepo?',
    initialValue: false,
  });

  if (clack.isCancel(isMonorepo)) {
    clack.cancel('Setup cancelled.');
    return process.exit(0) as never;
  }

  if (!isMonorepo) {
    return { appRoot: cwd };
  }

  const appRootInput = await clack.text({
    message: 'Where is your frontend app? (relative path)',
    placeholder: 'apps/web',
    validate: (value = '') => {
      if (!value.trim()) return 'Path is required';
      const abs = path.resolve(cwd, value);
      if (!existsSync(abs)) return `Directory not found: ${abs}`;
      return undefined;
    },
  });

  if (clack.isCancel(appRootInput)) {
    clack.cancel('Setup cancelled.');
    return process.exit(0) as never;
  }

  const resolved = path.resolve(cwd, appRootInput);
  writeConfigIfNeeded(cwd, appRootInput, options);
  return { appRoot: resolved };
}
