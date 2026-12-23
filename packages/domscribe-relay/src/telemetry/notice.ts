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
    if (!stream.isTTY || !state || !needsNotice(state, 'terminalShownAt')) {
      return false;
    }

    // Save once before printing. If the state cannot be saved, the notice
    // would otherwise be printed again on every start.
    if (!store.update((s) => startNotice(s, 'terminalShownAt'))) return false;

    let printed = false;
    store.update((s) => {
      // Another process may have shown it, or the user may have opted out.
      if (!needsNotice(s, 'terminalShownAt') || !resolveStatus(ctx, s).on) {
        return;
      }
      print(stream);
      printed = true;
      recordNoticeShown(s, 'terminalShownAt', ctx.now?.() ?? new Date());
    });
    return printed;
  } catch {
    // Telemetry must never affect the caller.
    return false;
  }
}

/** Where a notice was shown. Each is recorded, and shown, independently. */
type NoticeChannel = 'terminalShownAt' | 'overlayShownAt';

/**
 * Whether this channel still has to show the current notice. A newer Domscribe
 * on this machine may already have shown a newer one.
 */
function needsNotice(
  { notice }: TelemetryState,
  channel: NoticeChannel,
): boolean {
  if (!notice || notice.version < NOTICE_VERSION) return true;
  return notice.version === NOTICE_VERSION && notice[channel] === undefined;
}

/** Move an older notice to the current version, before anything is shown. */
function startNotice(s: TelemetryState, channel: NoticeChannel): void {
  if (needsNotice(s, channel) && s.notice?.version !== NOTICE_VERSION) {
    s.notice = { version: NOTICE_VERSION };
  }
}

/** Record that this channel showed the notice. Keeps the other channel's date. */
function recordNoticeShown(
  s: TelemetryState,
  channel: NoticeChannel,
  now: Date,
): void {
  startNotice(s, channel);
  s.notice = {
    ...s.notice,
    version: NOTICE_VERSION,
    [channel]: now.toISOString(),
  };
}

/** What the overlay needs to know about its card. */
export interface OverlayNotice {
  show: boolean;
  /** This install has already sent a report, so "nothing sent" would be false. */
  sent: boolean;
}

const HIDDEN: OverlayNotice = { show: false, sent: false };

/**
 * Whether the overlay should show its card. Never throws. It is hidden when
 * telemetry is off, the card was already shown for this notice version, or the
 * state cannot be saved, so it cannot come back on every page load.
 */
export function getOverlayNotice(ctx: TelemetryContext = {}): OverlayNotice {
  try {
    const store = openStore(ctx);
    const state = store.read();
    if (!state) return HIDDEN;
    if (!resolveStatus(ctx, state).on) {
      stopSendingIfEnvironmentOff(ctx);
      return HIDDEN;
    }
    if (!needsNotice(state, 'overlayShownAt')) return HIDDEN;
    if (!store.update((s) => startNotice(s, 'overlayShownAt'))) return HIDDEN;
    return { show: true, sent: state.lastReportedWeek !== undefined };
  } catch {
    return HIDDEN;
  }
}

/**
 * Record that a person could see the overlay card. This starts the 7-day clock
 * if the terminal notice has not.
 *
 * @returns whether the date was saved
 */
export function recordOverlayNoticeShown(ctx: TelemetryContext = {}): boolean {
  try {
    return openStore(ctx).update((s) => {
      if (!needsNotice(s, 'overlayShownAt') || !resolveStatus(ctx, s).on) {
        return;
      }
      recordNoticeShown(s, 'overlayShownAt', ctx.now?.() ?? new Date());
    });
  } catch {
    return false;
  }
}

function print(stream: NodeJS.WriteStream): void {
  // Without a listener, a closed terminal would crash the dev server.
  const ignore = () => undefined;
  stream.once('error', ignore);
  unpatchedWrite(stream).call(stream, NOTICE_TEXT, (error) => {
    if (!error) stream.off('error', ignore);
  });
}

type WriteText = (
  text: string,
  onDone: (error?: Error | null) => void,
) => boolean;

/**
 * The `write` of the stream's class. A dev server may patch `write` on stderr
 * itself: `nuxt dev` does, and sends the text to stdout.
 */
function unpatchedWrite(stream: NodeJS.WriteStream): WriteText {
  const prototype: Partial<NodeJS.WriteStream> | null =
    Object.getPrototypeOf(stream);
  return prototype?.write ?? stream.write;
}
