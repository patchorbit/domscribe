/**
 * The one-time terminal notice. Nothing is sent until 7 days after it.
 * @module @domscribe/relay/telemetry/notice
 */
import { openStore, resolveStatus, type TelemetryContext } from './settings.js';
import type { TelemetryState } from './store.js';
import { NOTICE_VERSION, stopSendingIfEnvironmentOff } from './telemetry.js';

export const NOTICE_TEXT = `[domscribe] Domscribe collects anonymous usage statistics.
            No code, file paths, project names or IDs. Nothing has been sent yet.
            See the exact data:  npx domscribe telemetry show
            Turn it off:         npx domscribe telemetry off
            Details:             https://domscribe.com/telemetry
`;

/**
 * Print the notice to an interactive terminal, once per machine for each
 * notice version. Safe to call from several places and processes. Never throws.
 *
 * @returns whether this call printed it
 */
export function showTelemetryNotice(
  ctx: TelemetryContext & { stream?: NodeJS.WriteStream } = {},
): boolean {
  try {
    const store = openStore(ctx);
    const state = store.read();
    if (!resolveStatus(ctx, state).on) {
      stopSendingIfEnvironmentOff(ctx);
      return false;
    }
    const stream = ctx.stream ?? process.stderr;
    if (!stream.isTTY || !state || !needsNotice(state)) return false;

    // Save once before printing. If the state cannot be saved, the notice
    // would otherwise be printed again on every start.
    const canSave = store.update((s) => {
      if (needsNotice(s) && s.notice?.version !== NOTICE_VERSION) {
        s.notice = { version: NOTICE_VERSION };
      }
    });
    if (!canSave) return false;

    let printed = false;
    store.update((s) => {
      // Another process may have shown it, or the user may have opted out.
      if (!needsNotice(s) || !resolveStatus(ctx, s).on) return;
      print(stream);
      printed = true;
      s.notice = {
        ...s.notice,
        version: NOTICE_VERSION,
        terminalShownAt: (ctx.now?.() ?? new Date()).toISOString(),
      };
    });
    return printed;
  } catch {
    // Telemetry must never affect the caller.
    return false;
  }
}

/** A newer Domscribe on this machine may already have shown a newer notice. */
function needsNotice({ notice }: TelemetryState): boolean {
  if (!notice || notice.version < NOTICE_VERSION) return true;
  return (
    notice.version === NOTICE_VERSION && notice.terminalShownAt === undefined
  );
}

function print(stream: NodeJS.WriteStream): void {
  // Without a listener, a closed terminal would crash the dev server.
  const ignore = () => undefined;
  stream.once('error', ignore);
  stream.write(NOTICE_TEXT, (error) => {
    if (!error) stream.off('error', ignore);
  });
}
