/**
 * The one-time terminal notice. Nothing is sent until 7 days after it.
 * @module @domscribe/relay/telemetry/notice
 */
import { openStore, resolveStatus, type TelemetryContext } from './settings.js';
import type { TelemetryState } from './store.js';
import {
  activeBlock,
  NOTICE_VERSION,
  stopSendingIfEnvironmentOff,
} from './telemetry.js';

export const NOTICE_TEXT = `[domscribe] Domscribe collects anonymous usage statistics.
            No code, file paths, project names or IDs. Nothing has been sent yet.
            See the exact data:  npx domscribe telemetry show
            Turn it off:         npx domscribe telemetry off
            Details:             https://domscribe.com/telemetry
`;

/** For an install that has sent a report, so "nothing sent" would be false. */
const NOTICE_TEXT_AFTER_REPORT = NOTICE_TEXT.replace(
  ' Nothing has been sent yet.',
  '',
);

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
    if (!stream.isTTY || !state || !canShow(ctx, state, 'terminalShownAt')) {
      return false;
    }

    // Save once before printing. If the state cannot be saved, the notice
    // would otherwise be printed again on every start.
    const saved = store.update((s) => {
      if (canShow(ctx, s, 'terminalShownAt')) startNotice(s);
    });
    if (!saved) return false;

    let printed = false;
    store.update((s) => {
      // Another process may have shown it, or the user may have opted out.
      if (!canShow(ctx, s, 'terminalShownAt')) return;
      print(stream, hasReported(s) ? NOTICE_TEXT_AFTER_REPORT : NOTICE_TEXT);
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

/**
 * Whether this channel may show the notice now. While an environment off
 * switch blocks sending, a notice would start the 7 days for someone who has
 * just opted out, so it waits.
 */
function canShow(
  ctx: TelemetryContext,
  state: TelemetryState,
  channel: NoticeChannel,
): boolean {
  return (
    needsNotice(state, channel) &&
    resolveStatus(ctx, state).on &&
    !activeBlock(state, ctx.now?.() ?? new Date())
  );
}

function hasReported(state: TelemetryState): boolean {
  return state.lastReportedWeek !== undefined;
}

/** Move an older notice to the current version, before anything is shown. */
function startNotice(s: TelemetryState): void {
  if (s.notice?.version !== NOTICE_VERSION) {
    s.notice = { version: NOTICE_VERSION };
  }
}

/** Record that this channel showed the notice. Keeps the other channel's date. */
function recordNoticeShown(
  s: TelemetryState,
  channel: NoticeChannel,
  now: Date,
): void {
  startNotice(s);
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
 * telemetry is off or blocked, the card was already shown for this notice
 * version, or the state cannot be saved, so it cannot come back on every page
 * load.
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
    if (!canShow(ctx, state, 'overlayShownAt')) return HIDDEN;

    let notice = HIDDEN;
    const saved = store.update((s) => {
      if (!canShow(ctx, s, 'overlayShownAt')) return;
      startNotice(s);
      notice = { show: true, sent: hasReported(s) };
    });
    return saved ? notice : HIDDEN;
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
      if (!canShow(ctx, s, 'overlayShownAt')) return;
      recordNoticeShown(s, 'overlayShownAt', ctx.now?.() ?? new Date());
    });
  } catch {
    return false;
  }
}

function print(stream: NodeJS.WriteStream, text: string): void {
  // Without a listener, a closed terminal would crash the dev server.
  const ignore = () => undefined;
  stream.once('error', ignore);
  unpatchedWrite(stream).call(stream, text, (error) => {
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
