import { z } from 'zod/v4';

/** Version of the anonymous usage report. Bump when a field is added. */
export const TELEMETRY_SCHEMA_VERSION = 1;

export const TELEMETRY_FRAMEWORKS = [
  'next',
  'nuxt',
  'react',
  'vue',
  'other',
] as const;
export const TELEMETRY_BUNDLERS = [
  'vite',
  'webpack',
  'turbopack',
  'other',
] as const;
export const TELEMETRY_AGENTS = [
  'claude-code',
  'codex',
  'copilot',
  'cursor',
  'gemini',
  'kiro',
  'other',
] as const;
export const TELEMETRY_OS = ['linux', 'macos', 'windows', 'other'] as const;
export const ACTIVE_DAYS = ['0', '1', '2-3', '4+'] as const;
export const COUNT_RANGES = ['0', '1-5', '6-20', '21-100', '101+'] as const;

const uniqueSet = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .array(z.enum(values))
    .refine((items) => new Set(items).size === items.length, {
      message: 'Values must be unique',
    });

/**
 * The only data Domscribe ever sends as usage telemetry.
 * Every value comes from a fixed list, a range or a version number.
 * Keep TELEMETRY.md in sync: a test fails if they disagree.
 */
export const TelemetryReportSchema = z
  .object({
    schema: z.literal(TELEMETRY_SCHEMA_VERSION),
    version: z
      .string()
      .regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}(-(alpha|beta|rc)\.\d{1,3})?$/),
    frameworks: uniqueSet(TELEMETRY_FRAMEWORKS),
    bundlers: uniqueSet(TELEMETRY_BUNDLERS),
    agents: uniqueSet(TELEMETRY_AGENTS),
    os: z.enum(TELEMETRY_OS),
    node: z.number().int().min(0).max(99),
    activeDays: z.enum(ACTIVE_DAYS),
    annotationsCreated: z.enum(COUNT_RANGES),
    annotationsResolved: z.enum(COUNT_RANGES),
    firstReportEver: z.boolean(),
    firstReportThisMonth: z.boolean(),
  })
  .strict();

export type TelemetryReport = z.infer<typeof TelemetryReportSchema>;

export function toCountRange(n: number): (typeof COUNT_RANGES)[number] {
  if (n <= 0) return '0';
  if (n <= 5) return '1-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  return '101+';
}

export function toActiveDays(n: number): (typeof ACTIVE_DAYS)[number] {
  if (n <= 0) return '0';
  if (n === 1) return '1';
  if (n <= 3) return '2-3';
  return '4+';
}

/** ISO 8601 week in UTC, e.g. `2026-W52`. */
export function isoWeek(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  // Move to the Thursday of this ISO week; its year is the ISO year.
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
