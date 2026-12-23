/**
 * Checks from time to time whether the weekly report is due.
 * @module @domscribe/relay/telemetry/schedule
 */
import type { TelemetryContext } from './settings.js';
import { sendReportIfDue } from './telemetry.js';

const FIRST_CHECK_MS = 30_000;
const CHECK_INTERVAL_MS = 3_600_000;
/** The longest time `setTimeout` accepts. */
const MAX_DELAY_MS = 2_147_483_647;

/**
 * Check after 30 seconds and then every hour, without keeping the process
 * alive. Only the relay may call this.
 *
 * @remarks
 * For tests, `DOMSCRIBE_TELEMETRY_DELAY_MS` changes the 30 seconds. It does not
 * change the 7 days after the notice, or the limit of one report a week.
 *
 * @returns a function that stops the checks
 */
export function scheduleReports(ctx: TelemetryContext): () => void {
  const check = () => void sendReportIfDue(ctx);
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(
    () => {
      interval = setInterval(check, CHECK_INTERVAL_MS);
      interval.unref();
      check();
    },
    firstCheckDelay(ctx.env ?? process.env),
  );
  first.unref();

  return () => {
    clearTimeout(first);
    clearInterval(interval);
  };
}

function firstCheckDelay(env: NodeJS.ProcessEnv): number {
  const value = env['DOMSCRIBE_TELEMETRY_DELAY_MS'] ?? '';
  const delay = Number(value);
  return /^\d+$/.test(value) && delay <= MAX_DELAY_MS ? delay : FIRST_CHECK_MS;
}
