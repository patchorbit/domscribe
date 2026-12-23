import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
} from 'aws-lambda';

import { createHandler } from './handler.js';
import type { PeriodTotals, TelemetryStorage } from './storage.js';

const NOW = new Date('2026-12-22T15:30:12Z');
const IP = '203.0.113.9';
const USER_AGENT = 'acme-agent';

const validReport = () => ({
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

/** An event whose caller details throw when read, not only when leaked. */
function createEvent(
  routeKey: string,
  body?: string,
  isBase64Encoded = false,
): APIGatewayProxyEventV2 {
  const event = { version: '2.0', routeKey, body, isBase64Encoded };
  for (const key of ['requestContext', 'headers', 'cookies', 'rawPath']) {
    Object.defineProperty(event, key, {
      enumerable: true,
      get() {
        throw new Error(`Read ${key} of ${IP} ${USER_AGENT}`);
      },
    });
  }
  return event as unknown as APIGatewayProxyEventV2;
}

function setup(totals: PeriodTotals[] = []) {
  const storage = {
    save: vi.fn<TelemetryStorage['save']>().mockResolvedValue(undefined),
    totals: vi.fn<TelemetryStorage['totals']>().mockResolvedValue(totals),
  };
  const logger = { error: vi.fn() };
  let now = NOW;
  const handler = createHandler(storage, () => now, logger);

  return {
    storage,
    logger,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    send: async (event: APIGatewayProxyEventV2) =>
      (await handler(
        event,
        {} as Context,
        () => undefined,
      )) as APIGatewayProxyStructuredResultV2,
  };
}

const post = (body?: string, isBase64Encoded = false) =>
  createEvent('POST /v1/report', body, isBase64Encoded);
const getTotals = () => createEvent('GET /v1/totals');

describe('createHandler', () => {
  describe('POST /v1/report', () => {
    it('should save a valid report with its week, month and expiry', async () => {
      const { send, storage } = setup();

      const response = await send(post(JSON.stringify(validReport())));

      expect(response).toEqual({ statusCode: 204 });
      expect(storage.save).toHaveBeenCalledExactlyOnceWith(
        validReport(),
        '2026-W52',
        '2026-12',
        Date.UTC(2026, 11, 21 + 385) / 1000,
      );
    });

    it('should give every report of a week the same expiry, within 13 months', async () => {
      const { send, storage, advance } = setup();
      advance(Date.UTC(2026, 11, 21) - NOW.getTime());
      await send(post(JSON.stringify(validReport())));
      advance(7 * 86_400_000 - 1);

      await send(post(JSON.stringify(validReport())));

      const [first, last] = storage.save.mock.calls.map((call) => call[3]);
      expect(first).toBe(last);
      // 13 months after the start of the week, less a week for late deletion.
      expect(first).toBeLessThan(Date.UTC(2028, 0, 21 - 7) / 1000);
    });

    it('should accept a base64-encoded body', async () => {
      const { send, storage } = setup();
      const body = Buffer.from(JSON.stringify(validReport()));

      const response = await send(post(body.toString('base64'), true));

      expect(response.statusCode).toBe(204);
      expect(storage.save).toHaveBeenCalledOnce();
    });

    const padded = (bytes: number) =>
      JSON.stringify(validReport()).padEnd(bytes, ' ');

    it('should accept a body of exactly 2 KB', async () => {
      const { send } = setup();

      expect((await send(post(padded(2048)))).statusCode).toBe(204);
    });

    it.each([
      ['no body', undefined, false],
      ['an extra field', JSON.stringify({ ...validReport(), ip: IP }), false],
      ['malformed JSON', '{"schema":1', false],
      ['a valid report padded over 2 KB', padded(2049), false],
      ['a 3 KB body', padded(3072), false],
      [
        'a base64 body over 2 KB when decoded',
        Buffer.from(padded(2049)).toString('base64'),
        true,
      ],
      [
        'a base64 body too long to be 2 KB, before decoding it',
        Buffer.from(JSON.stringify(validReport()))
          .toString('base64')
          .padEnd(2733, '\n'),
        true,
      ],
      [
        'a body over 2 KB in bytes but not in characters',
        JSON.stringify({ ...validReport(), os: 'é'.repeat(1000) }),
        false,
      ],
    ])('should reject %s and save nothing', async (_name, body, base64) => {
      const { send, storage, logger } = setup();

      const response = await send(post(body, base64));

      expect(response).toEqual({ statusCode: 400 });
      expect(storage.save).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should not pass caller details to storage or the log', async () => {
      const { send, storage, logger } = setup();
      const error = new Error(`Failed for ${IP} ${USER_AGENT}`);
      storage.save.mockResolvedValueOnce(undefined).mockRejectedValue(error);

      const saved = await send(post(JSON.stringify(validReport())));
      const failed = await send(post(JSON.stringify(validReport())));

      expect(saved.statusCode).toBe(204);
      expect(failed).toEqual({ statusCode: 503 });
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        'Telemetry storage failed: Error',
      );
      const written = JSON.stringify([
        storage.save.mock.calls,
        logger.error.mock.calls,
      ]);
      expect(written).not.toContain(IP);
      expect(written).not.toContain(USER_AGENT);
    });
  });

  describe('GET /v1/totals', () => {
    it('should return finished weeks only, with counts under 10 hidden', async () => {
      const { send } = setup([
        { period: '2026-W52', counts: { active: 500 } },
        { period: '2026-W51', counts: { active: 9 } },
        { period: '2026-W50', counts: { active: 10 } },
        { period: '2026-11', counts: { active: 500 } },
      ]);

      const response = await send(getTotals());

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body ?? '')).toEqual({
        totals: [
          { period: '2026-W51', counts: { active: '<10' } },
          { period: '2026-W50', counts: { active: 10 } },
        ],
      });
      expect(response.headers).toEqual({
        'content-type': 'application/json',
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*',
      });
    });

    it('should read storage at most once an hour', async () => {
      const { send, storage, advance } = setup();
      await send(getTotals());
      advance(3_599_000);
      await send(getTotals());
      expect(storage.totals).toHaveBeenCalledTimes(1);

      advance(1000);
      await send(getTotals());

      expect(storage.totals).toHaveBeenCalledTimes(2);
    });

    it('should return 503 without caching it when storage fails', async () => {
      const { send, storage, logger } = setup();
      storage.totals.mockRejectedValueOnce(new TypeError(IP));

      const failed = await send(getTotals());
      const retried = await send(getTotals());

      expect(failed).toEqual({ statusCode: 503 });
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        'Telemetry storage failed: TypeError',
      );
      expect(retried.statusCode).toBe(200);
    });
  });

  it('should return 404 for any other route', async () => {
    const { send } = setup();

    expect(await send(createEvent('$default'))).toEqual({ statusCode: 404 });
  });
});
