/**
 * Domscribe project configuration schema.
 * @module @domscribe/core/types/config
 */
import { z } from 'zod/v4';

/**
 * Schema for `domscribe.config.json`.
 *
 * @remarks
 * Used in monorepo setups where the coding agent starts at the repo root
 * but the frontend app lives in a subdirectory. The config file sits at
 * the repo root and points to the app root where `.domscribe/` is located.
 * A config without `appRoot` only carries other settings, such as `telemetry`.
 */
export const DomscribeConfigSchema = z.object({
  appRoot: z
    .string()
    .optional()
    .describe(
      'Relative path from the config file to the frontend app root directory. Optional, so a project can set only `telemetry`',
    ),
  telemetry: z
    .boolean()
    .optional()
    .describe(
      'Set to false to turn off anonymous usage telemetry for this project',
    ),
});

export type DomscribeConfig = z.infer<typeof DomscribeConfigSchema>;
