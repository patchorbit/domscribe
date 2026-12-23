/**
 * Checks from time to time whether the weekly report is due.
 * @module @domscribe/relay/telemetry/schedule
 */
import type { TelemetryContext } from './settings.js';
import { sendReportIfDue } from './telemetry.js';

const FIRST_CHECK_MS = 30_000;
const CHECK_INTERVAL_MS = 3_600_000;

/**
 * Check after 30 seconds and then every hour, without keeping the process
 * alive. Only the relay may call this.
 *
 * @returns a function that stops the checks
 */
export function scheduleReports(ctx: TelemetryContext): () => void {
  const check = () => void sendReportIfDue(ctx);
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    interval = setInterval(check, CHECK_INTERVAL_MS);
    interval.unref();
    check();
  }, FIRST_CHECK_MS);
  first.unref();

  return () => {
    clearTimeout(first);
    clearInterval(interval);
  };
}
