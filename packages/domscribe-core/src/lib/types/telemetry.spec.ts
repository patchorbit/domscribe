import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ACTIVE_DAYS,
  COUNT_RANGES,
  TELEMETRY_AGENTS,
  TELEMETRY_BUNDLERS,
  TELEMETRY_FRAMEWORKS,
  TELEMETRY_OS,
  TelemetryReportSchema,
  isoWeek,
  toActiveDays,
  toCountRange,
} from './telemetry.js';

const report = () => ({
  schema: 1,
  version: '0.9.0',
  frameworks: ['next'],
  bundlers: ['turbopack'],
  agents: ['claude-code'],
  os: 'linux',
  node: 24,
  activeDays: '2-3',
  annotationsCreated: '6-20',
  annotationsResolved: '1-5',
  firstReportEver: false,
  firstReportThisMonth: true,
});

describe('telemetry report schema', () => {
  it('accepts the example report', () => {
    expect(TelemetryReportSchema.parse(report())).toEqual(report());
  });

  it('knows every bundler, with "other" last', () => {
    expect(TELEMETRY_BUNDLERS).toEqual([
      'vite',
      'webpack',
      'turbopack',
      'other',
    ]);
  });

  it.each([
    ['an extra field', { path: '/x' }],
    ['an unknown agent', { agents: ['my-agent'] }],
    ['a custom version suffix', { version: '1.0.0-acme' }],
    ['duplicate values', { frameworks: ['next', 'next'] }],
  ])('rejects %s', (_name, patch) => {
    expect(
      TelemetryReportSchema.safeParse({ ...report(), ...patch }).success,
    ).toBe(false);
  });
});

describe('toCountRange', () => {
  it('buckets counts', () => {
    expect([0, 1, 5, 6, 20, 21, 100, 101].map(toCountRange)).toEqual([
      '0',
      '1-5',
      '1-5',
      '6-20',
      '6-20',
      '21-100',
      '21-100',
      '101+',
    ]);
  });
});

describe('toActiveDays', () => {
  it('buckets days', () => {
    expect([0, 1, 2, 3, 4, 9].map(toActiveDays)).toEqual([
      '0',
      '1',
      '2-3',
      '2-3',
      '4+',
      '4+',
    ]);
  });
});

describe('isoWeek', () => {
  it('handles year boundaries', () => {
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(new Date('2025-12-29T00:00:00Z'))).toBe('2026-W01');
  });
});

describe('TELEMETRY.md', () => {
  const md = readFileSync(
    fileURLToPath(new URL('../../../../../TELEMETRY.md', import.meta.url)),
    'utf8',
  );
  const section = md.split(/^## What is sent\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  const rows = section
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .slice(2)
    .map((l) => l.split('|').map((c) => c.trim()))
    .map((cells) => ({ name: cells[1].replace(/`/g, ''), text: cells[2] }));

  it('lists exactly the schema fields, in order', () => {
    expect(rows.map((r) => r.name)).toEqual(
      Object.keys(TelemetryReportSchema.shape),
    );
  });

  it.each([
    ['frameworks', TELEMETRY_FRAMEWORKS],
    ['bundlers', TELEMETRY_BUNDLERS],
    ['agents', TELEMETRY_AGENTS],
    ['os', TELEMETRY_OS],
    ['activeDays', ACTIVE_DAYS],
    ['annotationsCreated', COUNT_RANGES],
    ['annotationsResolved', COUNT_RANGES],
  ])('shows every %s value in its row', (field, values) => {
    const row = rows.find((r) => r.name === field);
    for (const v of values) expect(row?.text).toContain(`\`${v}\``);
  });
});
