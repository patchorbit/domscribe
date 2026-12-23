/**
 * Decides which totals are published. No count from 1 to 9 may be shown, or be
 * found by subtracting published numbers from each other.
 * @module @domscribe/telemetry-collector/suppression
 */
import { isoWeek } from '@domscribe/core';

import type { PeriodTotals } from './storage.js';

/** Counts below this are never published. */
const MIN_PUBLIC_COUNT = 10;
const HIDDEN = `<${MIN_PUBLIC_COUNT}`;

const MAX_WEEKS = 53;
const MAX_MONTHS = 24;

/** A report that arrives just before a period ends may be saved just after. */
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
 * The totals of finished periods, without small counts.
 *
 * @remarks
 * - Only finished periods, so that reading twice cannot show what one report
 *   added.
 * - Months have no breakdown by field. A month minus its visible weeks could
 *   show the hidden value of another week.
 * - For the same reason, a month is left out if any of its weeks is hidden, and
 *   until all of its weeks are finished.
 *
 * @param totals - Newest first.
 */
export function publishTotals(
  totals: PeriodTotals[],
  now: Date,
): PublicTotals[] {
  const currentWeek = isoWeek(new Date(now.getTime() - SETTLE_MS));
  const weeks = totals.filter(
    ({ period }) => isWeek(period) && period < currentWeek,
  );
  const hiddenWeeks = new Set(
    weeks
      .filter(({ counts }) => counts.active < MIN_PUBLIC_COUNT)
      .map(({ period }) => period),
  );
  const months = totals.filter(
    ({ period }) =>
      !isWeek(period) &&
      weeksOf(period).every(
        (week) => week < currentWeek && !hiddenWeeks.has(week),
      ),
  );

  return [
    ...weeks.slice(0, MAX_WEEKS).map(({ period, counts }) => ({
      period,
      counts: publishWeek(counts),
    })),
    ...months.slice(0, MAX_MONTHS).map(({ period, counts }) => ({
      period,
      counts: publishMonth(counts),
    })),
  ];
}

function publishMonth({ active, new: newInstalls }: Counts): PublicCounts {
  if (active < MIN_PUBLIC_COUNT) return { active: HIDDEN };
  if (!newInstalls) return { active };
  return { active, new: hideIfSmall(newInstalls, active) };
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

/** The ISO weeks that contain a day of this month. */
function weeksOf(month: string): string[] {
  const [year, monthNumber] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const weeks = Array.from({ length: days }, (_, day) =>
    isoWeek(new Date(Date.UTC(year, monthNumber - 1, day + 1))),
  );
  return [...new Set(weeks)];
}
