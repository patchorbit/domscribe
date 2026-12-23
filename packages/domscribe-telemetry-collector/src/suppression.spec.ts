import {
  ACTIVE_DAYS,
  COUNT_RANGES,
  TELEMETRY_AGENTS,
  TELEMETRY_BUNDLERS,
  TELEMETRY_FRAMEWORKS,
  TELEMETRY_OS,
} from '@domscribe/core';

import { publishTotals } from './suppression.js';

const NOW = new Date('2027-03-10T12:00:00Z'); // 2027-W10

const publishWeek = (counts: Record<string, number>) =>
  publishTotals([{ period: '2027-W09', counts }], NOW)[0].counts;
const publishMonth = (counts: Record<string, number>) =>
  publishTotals([{ period: '2027-02', counts }], NOW)[0].counts;

describe('publishTotals', () => {
  describe('weeks', () => {
    it('should hide counts from 1 to 9 and keep 10', () => {
      const counts = { active: 40, 'agent#codex': 10, 'agent#cursor': 9 };

      expect(publishWeek(counts)).toEqual({
        active: 40,
        'agent#codex': 10,
        'agent#cursor': '<10',
      });
    });

    it('should publish nothing but "<10" for a week with under 10 reports', () => {
      expect(publishWeek({ active: 9, 'os#linux': 9 })).toEqual({
        active: '<10',
      });
    });

    it('should never publish new installs or first reports of a month', () => {
      const counts = { active: 100, new: 50, firstThisMonth: 60 };

      expect(publishWeek(counts)).toEqual({ active: 100 });
    });

    it('should hide the next smallest value when subtraction would reveal one', () => {
      const counts = {
        active: 100,
        'os#linux': 65,
        'os#macos': 30,
        'os#other': 5,
      };

      expect(publishWeek(counts)).toEqual({
        active: 100,
        'os#linux': 65,
        'os#macos': '<10',
        'os#other': '<10',
      });
    });

    it('should leave out a field when all its values would be hidden', () => {
      const counts = { active: 18, 'os#linux': 9, 'os#macos': 9 };

      expect(publishWeek(counts)).toEqual({ active: 18 });
    });

    it('should hide a value that nearly every report has', () => {
      // 100 - 95 would show that 5 installs do not use it.
      const counts = {
        active: 100,
        'agent#codex': 95,
        'agent#kiro': 100,
        'agent#cursor': 90,
      };

      expect(publishWeek(counts)).toEqual({
        active: 100,
        'agent#codex': '<10',
        'agent#kiro': 100,
        'agent#cursor': 90,
      });
    });

    it('should never let anyone work out a small count, or a small group', () => {
      // Every way to split up to 45 reports over three values. Reports with the
      // same public result must differ in each hidden small count.
      const names = ['os#linux', 'os#macos', 'os#other'];
      const seen = new Map<string, number[][]>();
      for (let active = 10; active <= 45; active++) {
        for (let a = 0; a <= active; a++) {
          for (let b = 0; a + b <= active; b++) {
            const split = [a, b, active - a - b];
            const counts = Object.fromEntries(
              names.map((name, i) => [name, split[i]]).filter(([, n]) => n),
            );
            const output = publishWeek({ active, ...counts });
            const visible = names.reduce(
              (sum, name) => sum + (Number(output[name]) || 0),
              0,
            );
            if (names.some((name) => name in output)) {
              const rest = active - visible;
              expect(rest === 0 || rest >= 10, `${split}`).toBe(true);
            }
            const key = names.map((name) => output[name]).join() + active;
            seen.set(key, [...(seen.get(key) ?? []), split]);
          }
        }
      }

      const solved = [...seen.values()].filter((splits) =>
        [0, 1, 2].some((i) => {
          const values = new Set(splits.map((split) => split[i]));
          const [only] = values;
          return values.size === 1 && only > 0 && only < 10;
        }),
      );
      expect(solved).toEqual([]);
    });
  });

  describe('months', () => {
    it.each([
      ['few returning installs', 95],
      ['few new installs', 5],
    ])('should hide new installs when there are %s', (_name, count) => {
      expect(publishMonth({ active: 100, new: count })).toEqual({
        active: 100,
        new: '<10',
      });
    });

    it('should publish active and new installs, and nothing else', () => {
      const counts = { active: 100, new: 50, 'os#linux': 100 };

      expect(publishMonth(counts)).toEqual({ active: 100, new: 50 });
    });

    // February 2027 is exactly 2027-W05 to 2027-W08.
    const february = (weeks: number[], active: number) => [
      ...weeks.map((count, i) => ({
        period: `2027-W0${8 - i}`,
        counts: { active: count, 'os#linux': count },
      })),
      { period: '2027-02', counts: { active, 'os#linux': active } },
    ];

    it('should leave out a month with a hidden week', () => {
      // Otherwise 100 - 40 - 30 - 21 shows that the last week has 9.
      const totals = publishTotals(february([40, 30, 21, 9], 100), NOW);

      expect(totals.map(({ period }) => period)).toEqual([
        '2027-W08',
        '2027-W07',
        '2027-W06',
        '2027-W05',
      ]);
      expect(totals[3].counts).toEqual({ active: '<10' });
    });

    it('should not repeat weekly values in the month', () => {
      // Otherwise the month minus three weeks shows the hidden fourth value.
      const totals = publishTotals(february([40, 30, 20, 10], 100), NOW);

      expect(totals.at(-1)).toEqual({
        period: '2027-02',
        counts: { active: 100 },
      });
    });
  });

  describe('periods', () => {
    const periods = (now: string, ...names: string[]) =>
      publishTotals(
        names.map((period) => ({ period, counts: { active: 50 } })),
        new Date(now),
      ).map(({ period }) => period);

    it('should leave out the current week and month', () => {
      expect(
        periods(
          '2026-12-22T12:00:00Z',
          '2026-W52',
          '2026-W51',
          '2026-12',
          '2026-11',
        ),
      ).toEqual(['2026-W51', '2026-11']);
    });

    it('should wait for the last week of a month to finish', () => {
      // 1 January 2027 is a Friday in 2026-W53.
      const names = ['2026-W53', '2026-12'];

      expect(periods('2027-01-03T23:59:59Z', ...names)).toEqual([]);
      expect(periods('2027-01-04T00:02:00Z', ...names)).toEqual(names);
    });

    it('should wait for reports that arrived just before the end', () => {
      expect(periods('2027-01-04T00:00:01Z', '2026-W53')).toEqual([]);
    });

    it('should return at most 53 weeks and 24 months, of bounded size', () => {
      const range = (n: number) => Array.from({ length: n }, (_, i) => i);
      const names = [
        ...range(66).map((i) => `version#0.${100 + i}.0`),
        ...range(100).map((i) => `node#${i}`),
        ...TELEMETRY_FRAMEWORKS.map((v) => `framework#${v}`),
        ...TELEMETRY_BUNDLERS.map((v) => `bundler#${v}`),
        ...TELEMETRY_AGENTS.map((v) => `agent#${v}`),
        ...TELEMETRY_OS.map((v) => `os#${v}`),
        ...ACTIVE_DAYS.map((v) => `activeDays#${v}`),
        ...COUNT_RANGES.flatMap((v) => [
          `annotationsCreated#${v}`,
          `annotationsResolved#${v}`,
        ]),
      ];
      const counts = {
        active: 99_999_999,
        new: 11_111_111,
        ...Object.fromEntries(names.map((name) => [name, 11_111_111])),
      };
      const weeks = range(115).map((i) => ({
        period: `${2026 - Math.floor(i / 52)}-W${String(52 - (i % 52)).padStart(2, '0')}`,
        counts,
      }));
      const months = range(26).map((i) => ({
        period: `${2026 - Math.floor(i / 12)}-${String(12 - (i % 12)).padStart(2, '0')}`,
        counts,
      }));

      const totals = publishTotals([...weeks, ...months], NOW);

      expect(totals).toHaveLength(53 + 24);
      expect(Object.keys(totals[0].counts)).toHaveLength(names.length + 1);
      expect(JSON.stringify(totals).length).toBeLessThan(320 * 1024);
    });
  });
});
