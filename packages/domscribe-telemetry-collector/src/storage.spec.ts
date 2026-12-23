import {
  TransactionCanceledException,
  type DynamoDBClient,
  type QueryCommandInput,
  type TransactWriteItemsCommandInput,
} from '@aws-sdk/client-dynamodb';
import {
  ACTIVE_DAYS,
  COUNT_RANGES,
  TELEMETRY_AGENTS,
  TELEMETRY_BUNDLERS,
  TELEMETRY_FRAMEWORKS,
  TelemetryReportSchema,
  type TelemetryReport,
} from '@domscribe/core';

import { DynamoTelemetryStorage, parseVersionList } from './storage.js';

const TABLE = 'telemetry';

/** The largest report the schema accepts. */
const largestReport = (): TelemetryReport =>
  TelemetryReportSchema.parse({
    schema: 1,
    version: '999.999.999-alpha.999',
    frameworks: [...TELEMETRY_FRAMEWORKS],
    bundlers: [...TELEMETRY_BUNDLERS],
    agents: [...TELEMETRY_AGENTS],
    os: 'windows',
    node: 99,
    activeDays: ACTIVE_DAYS[2],
    annotationsCreated: COUNT_RANGES[3],
    annotationsResolved: COUNT_RANGES[3],
    firstReportEver: true,
    firstReportThisMonth: true,
  });

function setup(versions = '999.999.999-alpha.999') {
  const send = vi.fn().mockResolvedValue({});
  const storage = new DynamoTelemetryStorage(
    { send } as unknown as DynamoDBClient,
    TABLE,
    parseVersionList(versions),
  );
  return { send, storage };
}

const inputOf = <T>(send: ReturnType<typeof vi.fn>, call = 0): T =>
  send.mock.calls[call][0].input as T;

async function savedRequest(report: TelemetryReport) {
  const { send, storage } = setup();
  await storage.save(report, '2026-W52', '2026-12', 1_830_000_000);
  const input = inputOf<TransactWriteItemsCommandInput>(send);
  const [raw, week, month] = input.TransactItems ?? [];
  return { input, raw: raw?.Put, week: week?.Update, month: month?.Update };
}

const conflict = () =>
  new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }],
  });

describe('parseVersionList', () => {
  it('should accept comma-separated versions', () => {
    expect([...parseVersionList('0.9.0, 1.0.0-rc.1')]).toEqual([
      '0.9.0',
      '1.0.0-rc.1',
    ]);
  });

  it.each([undefined, '', '0.9.0,', '0.9.0;1.0.0', 'latest,0.9.0'])(
    'should treat %j as empty',
    (text) => {
      expect(parseVersionList(text).size).toBe(0);
    },
  );
});

describe('DynamoTelemetryStorage', () => {
  describe('save', () => {
    it('should store only the report, week, month and expiry under a random key', async () => {
      const report = largestReport();

      const { input, raw } = await savedRequest(report);

      expect(raw).toEqual({
        TableName: TABLE,
        Item: {
          pk: { S: `report#${input.ClientRequestToken}` },
          sk: { S: 'report' },
          report: { S: JSON.stringify(report) },
          week: { S: '2026-W52' },
          month: { S: '2026-12' },
          expiresAt: { N: '1830000000' },
        },
      });
      // Version 4 is fully random. Version 7 would reveal the arrival time.
      expect(input.ClientRequestToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    });

    it('should count every field once in the week and the month', async () => {
      const report = { ...largestReport(), agents: ['codex' as const] };

      const { week, month } = await savedRequest(report);

      expect(week?.Key).toEqual({
        pk: { S: 'totals#week' },
        sk: { S: '2026-W52' },
      });
      expect(month?.Key).toEqual({
        pk: { S: 'totals#month' },
        sk: { S: '2026-12' },
      });
      expect(Object.values(week?.ExpressionAttributeNames ?? {})).toEqual([
        'active',
        'new',
        'version#999.999.999-alpha.999',
        'framework#next',
        'framework#nuxt',
        'framework#react',
        'framework#vue',
        'framework#other',
        'bundler#vite',
        'bundler#webpack',
        'bundler#turbopack',
        'bundler#other',
        'agent#codex',
        'os#windows',
        'node#99',
        'activeDays#2-3',
        'annotationsCreated#21-100',
        'annotationsResolved#21-100',
      ]);
      expect(week?.ExpressionAttributeValues).toEqual({ ':one': { N: '1' } });
      expect(month?.ExpressionAttributeNames).toEqual(
        week?.ExpressionAttributeNames,
      );
    });

    it('should keep report values out of the expression text', async () => {
      const { week } = await savedRequest(largestReport());

      expect(week?.UpdateExpression).toMatch(/^ADD #c0 :one(, #c\d+ :one)+$/);
    });

    it('should count 1,000 made-up versions as one', async () => {
      const { send, storage } = setup('0.9.0,0.9.1');
      const counted = new Set<string>();

      for (let i = 0; i < 1000; i++) {
        const version = `${i}.0.0`;
        await storage.save({ ...largestReport(), version }, 'w', 'm', 1);
      }

      for (const [command] of send.mock.calls) {
        const [raw, week] = command.input.TransactItems;
        const names = Object.values<string>(
          week.Update.ExpressionAttributeNames,
        );
        names
          .filter((name) => name.startsWith('version#'))
          .forEach((name) => counted.add(name));
        expect(raw.Put.Item.report.S).toMatch(/"version":"\d+\.0\.0"/);
      }
      expect([...counted]).toEqual(['version#other']);
    });

    it('should leave the month alone after the first report of the month', async () => {
      const { input, week, month } = await savedRequest({
        ...largestReport(),
        firstReportEver: false,
        firstReportThisMonth: false,
      });

      const names = Object.values(week?.ExpressionAttributeNames ?? {});
      expect(input.TransactItems).toHaveLength(2);
      expect(month).toBeUndefined();
      expect(names).toContain('active');
      expect(names).not.toContain('new');
    });

    it('should fit the largest report in DynamoDB limits', async () => {
      const { input, week } = await savedRequest(largestReport());

      const names = Object.values(week?.ExpressionAttributeNames ?? {});
      expect(week?.UpdateExpression?.length).toBeLessThan(4096);
      expect(new Set(names).size).toBe(names.length);
      expect(names.length).toBeLessThan(300);
      expect(input.ClientRequestToken?.length).toBeLessThanOrEqual(36);
      expect(JSON.stringify(input).length).toBeLessThan(8 * 1024);
    });

    it('should retry a conflict with the same request token', async () => {
      const { send, storage } = setup();
      send.mockRejectedValueOnce(conflict());

      await storage.save(largestReport(), '2026-W52', '2026-12', 1);

      expect(send).toHaveBeenCalledTimes(2);
      expect(inputOf(send, 1)).toEqual(inputOf(send, 0));
    });

    it('should give up after repeated conflicts', async () => {
      const { send, storage } = setup();
      send.mockRejectedValue(conflict());

      const save = storage.save(largestReport(), '2026-W52', '2026-12', 1);

      await expect(save).rejects.toThrow('cancelled');
      expect(send).toHaveBeenCalledTimes(5);
    });

    it('should not retry any other error', async () => {
      const { send, storage } = setup();
      send.mockRejectedValue(new Error('denied'));

      const save = storage.save(largestReport(), '2026-W52', '2026-12', 1);

      await expect(save).rejects.toThrow('denied');
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('totals', () => {
    it('should query a bounded number of the latest weeks and months', async () => {
      const { send, storage } = setup();

      await storage.totals();

      const queries = [0, 1].map((n) => inputOf<QueryCommandInput>(send, n));
      expect(send).toHaveBeenCalledTimes(2);
      expect(
        queries.map((q) => [
          q.ExpressionAttributeValues?.[':pk'],
          q.Limit,
          q.ScanIndexForward,
        ]),
      ).toEqual([
        [{ S: 'totals#week' }, 115, false],
        [{ S: 'totals#month' }, 26, false],
      ]);
    });

    it('should return the counts of each period, weeks first', async () => {
      const { send, storage } = setup();
      const item = (sk: string) => ({
        pk: { S: 'totals' },
        sk: { S: sk },
        active: { N: '12' },
        'os#linux': { N: '3' },
      });
      send
        .mockResolvedValueOnce({ Items: [item('2026-W52'), item('2026-W51')] })
        .mockResolvedValueOnce({ Items: [item('2026-12')] });

      const totals = await storage.totals();

      const counts = { active: 12, 'os#linux': 3 };
      expect(totals).toEqual([
        { period: '2026-W52', counts },
        { period: '2026-W51', counts },
        { period: '2026-12', counts },
      ]);
    });
  });
});
