/**
 * Decides which totals are published. No published week shows a count from 1 to
 * 9, and none can be worked out from the published numbers of that week.
 * @module @domscribe/telemetry-collector/suppression
 */
import { isoWeek } from '@domscribe/core';

import type { PeriodTotals } from './storage.js';

/** Counts below this are never published. */
const MIN_PUBLIC_COUNT = 10;
const HIDDEN = `<${MIN_PUBLIC_COUNT}`;

const MAX_WEEKS = 53;

/** A report that arrives just before a week ends may be saved just after. */
const SETTLE_MS = 60_000;

/** Every report has exactly one value, so the counts add up to `active`. */
const SINGLE_VALUE_FIELDS = [
  'version',
  'os',
  'node',
  'activeDays',
  'annotationsCreated',
  'annotationsResolved',
];
/** A report can have several values or none. */
const MULTI_VALUE_FIELDS = ['framework', 'bundler', 'agent'];

type Counts = Record<string, number>;
type PublicCounts = Record<string, number | typeof HIDDEN>;

export interface PublicTotals {
  readonly period: string;
  readonly counts: PublicCounts;
}

/**
 * The totals of finished weeks, without small counts.
 *
 * @remarks
 * - Only finished weeks, so that reading twice cannot show what one report
 *   added.
 * - Never months. A month minus its visible weeks could show a hidden count.
 * - Never new installs, which are only for the maintainer.
 *
 * @param totals - Newest first.
 */
export function publishTotals(
  totals: PeriodTotals[],
  now: Date,
): PublicTotals[] {
  const currentWeek = isoWeek(new Date(now.getTime() - SETTLE_MS));
  return totals
    .filter(({ period }) => isWeek(period) && period < currentWeek)
    .slice(0, MAX_WEEKS)
    .map(({ period, counts }) => ({ period, counts: publishWeek(counts) }));
}

function publishWeek(counts: Counts): PublicCounts {
  const { active } = counts;
  if (active < MIN_PUBLIC_COUNT) return { active: HIDDEN };

  const published: PublicCounts = { active };
  for (const field of MULTI_VALUE_FIELDS) {
    for (const [name, count] of valuesOf(field, counts)) {
      published[name] = hideIfSmall(count, active);
    }
  }
  for (const field of SINGLE_VALUE_FIELDS) {
    Object.assign(published, publishSingleValueField(valuesOf(field, counts)));
  }
  return published;
}

/** Hides a count if it, or the number of other reports, is small. */
function hideIfSmall(count: number, active: number) {
  const others = active - count;
  const isSmall =
    count < MIN_PUBLIC_COUNT || (others > 0 && others < MIN_PUBLIC_COUNT);
  return isSmall ? HIDDEN : count;
}

/**
 * Hides the small counts of a field, and enough larger ones to protect them.
 * Leaves the field out if that hides everything.
 *
 * @remarks
 * Anyone can work out the sum of the hidden counts. It gives small ones away if
 * there is only one, if the sum itself is small, or if all must be 1 or 9.
 * Then:
 *
 * 1. Hide the next smallest count.
 * 2. Keep going while the next one is not larger than the hidden sum. Without
 *    this step, the next visible count can limit the hidden ones to one answer.
 */
function publishSingleValueField(values: Array<[string, number]>) {
  const sorted = [...values].sort(([, a], [, b]) => a - b);
  const small = sorted.filter(([, count]) => count < MIN_PUBLIC_COUNT).length;
  let hidden = small;
  let sum = sorted.slice(0, small).reduce((total, [, n]) => total + n, 0);

  const isRevealed =
    small > 0 &&
    (small === 1 ||
      sum < MIN_PUBLIC_COUNT ||
      sum === small ||
      sum === small * (MIN_PUBLIC_COUNT - 1));
  while (
    isRevealed &&
    hidden < sorted.length &&
    (hidden === small || sorted[hidden][1] <= sum)
  ) {
    sum += sorted[hidden][1];
    hidden++;
  }

  if (hidden === sorted.length) return {};
  return Object.fromEntries(
    sorted.map(([name, count], i) => [name, i < hidden ? HIDDEN : count]),
  );
}

function valuesOf(field: string, counts: Counts): Array<[string, number]> {
  return Object.entries(counts).filter(([name]) =>
    name.startsWith(`${field}#`),
  );
}

function isWeek(period: string): boolean {
  return period.includes('W');
}
