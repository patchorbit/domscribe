/**
 * Records local usage counts and sends the weekly anonymous report.
 * Nothing here throws into its caller or prints anything.
 * @module @domscribe/relay/telemetry
 */
import {
  isoWeek,
  TELEMETRY_AGENTS,
  TELEMETRY_BUNDLERS,
  TELEMETRY_FRAMEWORKS,
  TELEMETRY_SCHEMA_VERSION,
  TelemetryReportSchema,
  toActiveDays,
  toCountRange,
  type TelemetryReport,
} from '@domscribe/core';
import { z } from 'zod';

import { RELAY_VERSION } from '../version.js';
import { detectAgent, detectFramework } from './detect.js';
import {
  openStore,
  resolveStatus,
  type OffReason,
  type TelemetryContext,
  type TelemetryStatus,
} from './settings.js';
import {
  emptyPending,
  type TelemetryState,
  type TelemetryStore,
} from './store.js';

/** Bump when the report changes, so everyone is shown the notice again. */
export const NOTICE_VERSION = 1;

const ENDPOINT = 'https://telemetry.domscribe.com/v1/report';
const SEND_TIMEOUT_MS = 2000;
const DAY_MS = 86_400_000;
const NOTICE_PERIOD_MS = 7 * DAY_MS;
/** Sending stops for at least this long after an off switch was last seen. */
const MIN_BLOCK_MS = 7 * DAY_MS;
/** One day longer, so the file is rewritten about once a day at most. */
const BLOCK_MS = MIN_BLOCK_MS + DAY_MS;

export interface UsageEvent {
  bundler?: string;
  /** Agent or raw MCP client name. Only the matching fixed value is stored. */
  agent?: string;
  created?: number;
  resolved?: number;
}

/** Count local usage for the next report. Does nothing when telemetry is off. */
export function recordUsage(
  event: UsageEvent,
  ctx: TelemetryContext = {},
): void {
  try {
    const store = openStore(ctx);
    const status = resolveStatus(ctx, store.read());
    if (!status.on) {
      blockIfEnvironmentOff(status, store, ctx);
      return;
    }

    const day = currentTime(ctx).toISOString().slice(0, 10);
    const framework =
      ctx.workspaceRoot === undefined
        ? undefined
        : detectFramework(ctx.workspaceRoot);
    const bundler = TELEMETRY_BUNDLERS.find((b) => b === event.bundler);
    const agent =
      event.agent === undefined ? undefined : detectAgent(event.agent);

    store.update((s) => {
      // The user may have opted out since the check above.
      if (!resolveStatus(ctx, s).on) return;
      addUnique(s.pending.days, day);
      addUnique(s.pending.frameworks, framework);
      addUnique(s.pending.bundlers, bundler);
      addUnique(s.pending.agents, agent);
      s.pending.created += toCount(event.created);
      s.pending.resolved += toCount(event.resolved);
    });
  } catch {
    // Telemetry must never affect the caller.
  }
}

/**
 * The exact report that would be sent now, whether or not one is due.
 * `undefined` if the state cannot be read or the report would be invalid.
 */
export function buildReport(
  ctx: TelemetryContext = {},
): TelemetryReport | undefined {
  try {
    const state = openStore(ctx).read();
    return state && toReport(state, currentTime(ctx));
  } catch {
    return undefined;
  }
}

/**
 * A valid report with no usage, for when there is no usable report to show.
 * It is never sent. Always returns a report.
 */
export function buildEmptyReport(ctx: TelemetryContext = {}): TelemetryReport {
  return (
    toReport({ schema: 1, pending: emptyPending() }, currentTime(ctx)) ?? {
      schema: TELEMETRY_SCHEMA_VERSION,
      version: '0.0.0',
      frameworks: [],
      bundlers: [],
      agents: [],
      os: operatingSystem(),
      node: 0,
      activeDays: '0',
      annotationsCreated: '0',
      annotationsResolved: '0',
      firstReportEver: true,
      firstReportThisMonth: true,
    }
  );
}

/**
 * The report to show the user, and why it is empty if it is.
 * `unreadable`: the saved state cannot be read. `invalid`: it can be read,
 * but does not make a valid report. Either way the sender sends nothing.
 */
export function previewReport(ctx: TelemetryContext = {}): {
  report: TelemetryReport;
  problem?: 'unreadable' | 'invalid';
} {
  try {
    const state = openStore(ctx).read();
    if (!state) return { report: buildEmptyReport(ctx), problem: 'unreadable' };
    const report = toReport(state, currentTime(ctx));
    return report
      ? { report }
      : { report: buildEmptyReport(ctx), problem: 'invalid' };
  } catch {
    return { report: buildEmptyReport(ctx), problem: 'unreadable' };
  }
}

export type SendOutlook =
  | { sends: 'off'; reason: OffReason }
  | { sends: 'due' }
  | ({ sends: 'later' } & NotDue);

/** Whether, and when, the pending report would be sent. Never throws. */
export function getSendOutlook(ctx: TelemetryContext = {}): SendOutlook {
  try {
    const state = openStore(ctx).read();
    const status = resolveStatus(ctx, state);
    if (!status.on) return { sends: 'off', reason: status.reason };
    const now = currentTime(ctx);
    const notDue =
      state &&
      (whyNotDue(state, now) ??
        // The sender sends nothing if the report is not valid.
        (toReport(state, now) ? undefined : { reason: 'invalid-report' }));
    return notDue ? { sends: 'later', ...notDue } : { sends: 'due' };
  } catch {
    return { sends: 'off', reason: 'unreadable' };
  }
}

/** Send at most one report per week. Only the relay may call this. */
export async function sendReportIfDue(
  ctx: TelemetryContext = {},
): Promise<'sent' | 'not-due' | 'off' | 'failed'> {
  try {
    const store = openStore(ctx);
    const state = store.read();
    const status = resolveStatus(ctx, state);
    if (!status.on) {
      blockIfEnvironmentOff(status, store, ctx);
      return 'off';
    }
    if (!state || !isDue(state, currentTime(ctx))) return 'not-due';

    const claim: { report?: TelemetryReport } = {};
    const saved = store.update((s) => {
      // Check everything again: only this copy is protected by the lock.
      const now = currentTime(ctx);
      if (!resolveStatus(ctx, s).on || !isDue(s, now)) return;
      claim.report = toReport(s, now);
      if (!claim.report) return;
      s.lastReportedWeek = isoWeek(now);
      s.lastReportedMonth = isoMonth(now);
      s.pending = emptyPending();
    });
    if (!saved) return 'failed';
    if (!claim.report) return 'not-due';

    const env = ctx.env ?? process.env;
    const response = await (ctx.fetch ?? fetch)(
      env['DOMSCRIBE_TELEMETRY_ENDPOINT'] || ENDPOINT,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(claim.report),
        redirect: 'error',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
    return response.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Save the user's choice for this machine. Turning telemetry off also deletes
 * unsent data, and works even if the state file is damaged.
 *
 * @returns `false` if the choice was not saved
 */
export function setTelemetryEnabled(
  on: boolean,
  ctx: TelemetryContext = {},
): boolean {
  try {
    const store = openStore(ctx);
    if (on) return store.update((s) => void delete s.enabled);
    return store.update(
      (s) => {
        s.enabled = false;
        s.pending = emptyPending();
      },
      { replaceInvalid: true },
    );
  } catch {
    return false;
  }
}

/**
 * Stop sending on this machine for a while if this process sees an
 * environment off switch. `recordUsage` and `sendReportIfDue` already do this;
 * call it where a Domscribe process uses neither. Records nothing.
 */
export function stopSendingIfEnvironmentOff(ctx: TelemetryContext = {}): void {
  try {
    const store = openStore(ctx);
    blockIfEnvironmentOff(resolveStatus(ctx, store.read()), store, ctx);
  } catch {
    // Telemetry must never affect the caller.
  }
}

/**
 * An older relay may have started without the environment switch this process
 * sees, so stop sending on the whole machine for a while.
 */
function blockIfEnvironmentOff(
  status: TelemetryStatus,
  store: TelemetryStore,
  ctx: TelemetryContext,
): void {
  if (status.on || !['env', 'do-not-track', 'ci'].includes(status.reason)) {
    return;
  }
  const now = currentTime(ctx).getTime();
  const isBlocked = (s: TelemetryState) =>
    parseTime(s.blockedUntil) >= now + MIN_BLOCK_MS;

  const state = store.read();
  if (!state || isBlocked(state)) return;
  store.update((s) => {
    if (!isBlocked(s)) s.blockedUntil = new Date(now + BLOCK_MS).toISOString();
  });
}

/**
 * The environment block in force, if any. A block whose end is not a valid
 * date never ends, and has no `until`.
 */
export function activeBlock(
  { blockedUntil }: TelemetryState,
  now: Date,
): { until?: Date } | undefined {
  if (blockedUntil === undefined) return undefined;
  const until = parseTime(blockedUntil);
  if (until <= now.getTime()) return undefined;
  return Number.isNaN(until) ? {} : { until: new Date(until) };
}

/** Why a report would not be sent now. `until` is when that stops, if known. */
export type NotDue =
  | { reason: 'blocked'; until?: Date }
  | { reason: 'notice-not-shown' }
  | { reason: 'notice-period'; until: Date }
  | { reason: 'already-reported' }
  | { reason: 'no-usage' }
  | { reason: 'invalid-report' };

/** The first reason a report is not due, or `undefined` if it is due. */
function whyNotDue(state: TelemetryState, now: Date): NotDue | undefined {
  const block = activeBlock(state, now);
  if (block) return { reason: 'blocked', ...block };
  const time = now.getTime();
  const notice = noticeShown(state.notice);
  if (!notice) return { reason: 'notice-not-shown' };
  if (!(notice.latest <= time && time - notice.earliest >= NOTICE_PERIOD_MS)) {
    return {
      reason: 'notice-period',
      until: new Date(notice.earliest + NOTICE_PERIOD_MS),
    };
  }
  if (isoWeek(now) === state.lastReportedWeek) {
    return { reason: 'already-reported' };
  }
  if (state.pending.days.length === 0) return { reason: 'no-usage' };
  return undefined;
}

function isDue(state: TelemetryState, now: Date): boolean {
  return whyNotDue(state, now) === undefined;
}

/** When the current notice was first and last shown, if validly recorded. */
function noticeShown(
  notice: TelemetryState['notice'],
): { earliest: number; latest: number } | undefined {
  if (notice?.version !== NOTICE_VERSION) return undefined;
  const shown = [notice.terminalShownAt, notice.overlayShownAt]
    .filter((value) => value !== undefined)
    .map(parseTime);
  if (shown.length === 0 || shown.some(Number.isNaN)) return undefined;
  return { earliest: Math.min(...shown), latest: Math.max(...shown) };
}

function toReport(
  state: TelemetryState,
  now: Date,
): TelemetryReport | undefined {
  const { pending } = state;
  return TelemetryReportSchema.safeParse({
    schema: TELEMETRY_SCHEMA_VERSION,
    version: RELAY_VERSION,
    frameworks: knownValues(TELEMETRY_FRAMEWORKS, pending.frameworks),
    bundlers: knownValues(TELEMETRY_BUNDLERS, pending.bundlers),
    agents: knownValues(TELEMETRY_AGENTS, pending.agents),
    os: operatingSystem(),
    node: Number.parseInt(process.versions.node, 10),
    activeDays: toActiveDays(new Set(pending.days).size),
    annotationsCreated: toCountRange(pending.created),
    annotationsResolved: toCountRange(pending.resolved),
    firstReportEver: state.lastReportedWeek === undefined,
    firstReportThisMonth: state.lastReportedMonth !== isoMonth(now),
  } satisfies TelemetryReport).data;
}

/** The listed values that occur in `found`, sorted, each once. */
function knownValues<T extends string>(
  list: readonly T[],
  found: readonly string[],
): T[] {
  return list.filter((value) => found.includes(value)).sort();
}

function operatingSystem(): TelemetryReport['os'] {
  switch (process.platform) {
    case 'linux':
      return 'linux';
    case 'darwin':
      return 'macos';
    case 'win32':
      return 'windows';
    default:
      return 'other';
  }
}

function currentTime(ctx: TelemetryContext): Date {
  return ctx.now?.() ?? new Date();
}

/** UTC month, e.g. `2026-12`. */
function isoMonth(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** `NaN` unless the value is a UTC ISO time; `Date.parse` accepts even "1". */
function parseTime(value: string | undefined): number {
  return z.iso.datetime().safeParse(value).success
    ? Date.parse(value as string)
    : NaN;
}

function addUnique(list: string[], value: string | undefined): void {
  if (value !== undefined && !list.includes(value)) list.push(value);
}

function toCount(value: number | undefined): number {
  return Number.isSafeInteger(value) ? Math.max(0, value as number) : 0;
}
