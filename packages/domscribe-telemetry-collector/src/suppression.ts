/**
 * Hides small counts before totals are published.
 * @module @domscribe/telemetry-collector/suppression
 */

/** Counts below this are never published. */
const MIN_PUBLIC_COUNT = 10;
const HIDDEN = `<${MIN_PUBLIC_COUNT}`;

/**
 * Fields with exactly one value per report. Their counts add up to `active`,
 * so a single hidden count could be found by subtraction. A report can name
 * several frameworks, bundlers or agents, so those do not add up.
 */
const SINGLE_VALUE_FIELDS = [
  'version',
  'os',
  'node',
  'activeDays',
  'annotationsCreated',
  'annotationsResolved',
];

export type PublicCounts = Record<string, number | typeof HIDDEN>;

/** Replace every count from 1 to 9, and any count that would reveal one. */
export function hideSmallCounts(counts: Record<string, number>): PublicCounts {
  const entries = Object.entries(counts);
  const revealing = new Set(
    SINGLE_VALUE_FIELDS.flatMap((field) =>
      findRevealing(entries.filter(([name]) => name.startsWith(`${field}#`))),
    ),
  );

  return Object.fromEntries(
    entries.map(([name, count]) => [
      name,
      count < MIN_PUBLIC_COUNT || revealing.has(name) ? HIDDEN : count,
    ]),
  );
}

/** Names of the larger counts to hide so that the small ones stay hidden. */
function findRevealing(field: Array<[string, number]>): string[] {
  const small = field.filter(([, count]) => count < MIN_PUBLIC_COUNT);
  const large = field.filter(([, count]) => count >= MIN_PUBLIC_COUNT);
  if (small.length === 0 || large.length === 0) return [];

  // Anyone can work out the sum of the hidden counts. That gives them away if
  // there is only one, or if all of them must be 1 or all must be 9.
  const sum = small.reduce((total, [, count]) => total + count, 0);
  const isRevealed =
    small.length === 1 ||
    sum === small.length ||
    sum === small.length * (MIN_PUBLIC_COUNT - 1);
  if (!isRevealed) return [];

  // Include ties: a visible equal value would give an upper limit that can
  // reveal the hidden one.
  const nextSmallest = Math.min(...large.map(([, count]) => count));
  return large
    .filter(([, count]) => count === nextSmallest)
    .map(([name]) => name);
}
