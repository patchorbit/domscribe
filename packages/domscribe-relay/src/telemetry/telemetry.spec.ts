import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TelemetryReportSchema } from '@domscribe/core';

import type { TelemetryContext } from './settings.js';
import { TelemetryStore } from './store.js';
import {
  buildReport,
  NOTICE_VERSION,
  recordUsage,
  sendReportIfDue,
  setTelemetryEnabled,
  stopSendingIfEnvironmentOff,
} from './telemetry.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('telemetry', () => {
  let root: string;
  let configDir: string;
  let stateFile: string;
  let store: TelemetryStore;
  let time: number;
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  const context = (extra: TelemetryContext = {}): TelemetryContext => ({
    configDir,
    env: {},
    now: () => new Date(time),
    fetch: fetchSpy,
    ...extra,
  });
  const showNotice = (at: string, version = NOTICE_VERSION) =>
    store.update((s) => void (s.notice = { version, terminalShownAt: at }));
  const ago = (ms: number) => new Date(time - ms).toISOString();
  const makeDue = () => {
    showNotice(ago(7 * DAY));
    recordUsage({ created: 1 }, context());
  };
  const sentBody = (call = 0) =>
    JSON.parse(String(fetchSpy.mock.calls[call][1]?.body));

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-telemetry-'));
    configDir = path.join(root, 'config');
    stateFile = path.join(configDir, 'telemetry.json');
    store = new TelemetryStore(configDir);
    time = Date.parse('2027-01-04T12:00:00.000Z');
    fetchSpy = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  describe('off switches', () => {
    it.each([
      ['env', { DOMSCRIBE_TELEMETRY: '0' }],
      ['do-not-track', { DO_NOT_TRACK: '1' }],
      ['ci', { CI: 'true' }],
    ])('should not send and should block for 8 days on %s', async (_, env) => {
      makeDue();

      expect(await sendReportIfDue(context({ env }))).toBe('off');
      expect(store.read()?.blockedUntil).toBe(ago(-8 * DAY));

      expect(await sendReportIfDue(context())).toBe('not-due');
      time += 8 * DAY - 1;
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
      time += 1;
      expect(await sendReportIfDue(context())).toBe('sent');
    });

    it('should stop sending after recordUsage saw DO_NOT_TRACK', async () => {
      makeDue();
      const { pending } = store.read() ?? {};

      recordUsage({ created: 5 }, context({ env: { DO_NOT_TRACK: '1' } }));

      expect(store.read()?.pending).toEqual(pending);
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should block without recording usage through stopSendingIfEnvironmentOff', () => {
      stopSendingIfEnvironmentOff(context());
      expect(existsSync(stateFile)).toBe(false);

      stopSendingIfEnvironmentOff(context({ env: { DO_NOT_TRACK: '1' } }));

      expect(store.read()?.blockedUntil).toBe(ago(-8 * DAY));
      expect(store.read()?.pending.days).toEqual([]);
    });

    it('should extend the block only when under 7 days are left', () => {
      const env = { DO_NOT_TRACK: '1' };
      recordUsage({}, context({ env }));
      const first = store.read()?.blockedUntil;

      time += DAY;
      recordUsage({}, context({ env }));
      expect(store.read()?.blockedUntil).toBe(first);

      time += 1;
      recordUsage({}, context({ env }));
      expect(store.read()?.blockedUntil).toBe(ago(-8 * DAY));
    });

    it('should block for 7 full days after the last sighting', async () => {
      const env = { DO_NOT_TRACK: '1' };
      makeDue();
      recordUsage({}, context({ env }));
      time += DAY - 60_000;
      recordUsage({}, context({ env }));
      const lastSeen = time;

      for (time += HOUR; time < lastSeen + 7 * DAY; time += HOUR) {
        expect(await sendReportIfDue(context())).toBe('not-due');
      }
      time = lastSeen + 7 * DAY - 1;
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();

      time = lastSeen + 8 * DAY;
      expect(await sendReportIfDue(context())).toBe('sent');
    });

    it('should stop only the project that turned telemetry off', async () => {
      makeDue();
      const workspaceRoot = path.join(root, 'app');
      mkdirSync(workspaceRoot);
      writeFileSync(
        path.join(workspaceRoot, 'domscribe.config.json'),
        '{"telemetry": false}',
      );
      const before = store.read();

      recordUsage({ created: 9 }, context({ workspaceRoot }));

      expect(await sendReportIfDue(context({ workspaceRoot }))).toBe('off');
      expect(store.read()).toEqual(before);
      expect(await sendReportIfDue(context())).toBe('sent');
    });

    it('should delete unsent data and send nothing on off', async () => {
      makeDue();

      expect(setTelemetryEnabled(false, context())).toBe(true);
      recordUsage({ created: 1 }, context());

      expect(store.read()?.pending).toEqual({
        days: [],
        frameworks: [],
        bundlers: [],
        agents: [],
        created: 0,
        resolved: 0,
      });
      expect(await sendReportIfDue(context())).toBe('off');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should let on reverse only off', async () => {
      makeDue();
      setTelemetryEnabled(false, context());

      expect(setTelemetryEnabled(true, context())).toBe(true);
      recordUsage({}, context());

      expect(
        await sendReportIfDue(context({ env: { DO_NOT_TRACK: '1' } })),
      ).toBe('off');
      setTelemetryEnabled(true, context());
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should keep an invalid state file until the user turns it off', async () => {
      mkdirSync(configDir);
      writeFileSync(stateFile, '{');

      recordUsage({}, context());
      recordUsage({}, context({ env: { CI: '1' } }));
      expect(await sendReportIfDue(context())).toBe('off');
      expect(setTelemetryEnabled(true, context())).toBe(false);
      expect(buildReport(context())).toBeUndefined();
      expect(readFileSync(stateFile, 'utf-8')).toBe('{');

      expect(setTelemetryEnabled(false, context())).toBe(true);
      expect(store.read()?.enabled).toBe(false);
    });
  });

  describe('when a report is due', () => {
    it('should not send before a notice, or for an older one', async () => {
      recordUsage({}, context());
      expect(await sendReportIfDue(context())).toBe('not-due');

      showNotice(ago(30 * DAY), NOTICE_VERSION - 1);
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should send once, 7 days after the notice, then once a week', async () => {
      recordUsage({}, context());
      showNotice(ago(6 * DAY + 23 * HOUR));
      expect(await sendReportIfDue(context())).toBe('not-due');

      time += HOUR;
      expect(await sendReportIfDue(context())).toBe('sent');
      recordUsage({}, context());
      expect(await sendReportIfDue(context())).toBe('not-due');
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      time += 7 * DAY;
      expect(await sendReportIfDue(context())).toBe('sent');
      time += 7 * DAY;
      expect(await sendReportIfDue(context())).toBe('not-due'); // no new usage
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('should count from the earliest time the notice was shown', async () => {
      recordUsage({}, context());
      store.update((s) => {
        s.notice = {
          version: NOTICE_VERSION,
          terminalShownAt: ago(DAY),
          overlayShownAt: ago(8 * DAY),
        };
      });

      expect(await sendReportIfDue(context())).toBe('sent');
    });

    it.each(['garbage', '1', '', '2027-01-05T00:00:00.000Z'])(
      'should not send when a notice date is "%s"',
      async (date) => {
        recordUsage({}, context());
        showNotice(date);
        expect(await sendReportIfDue(context())).toBe('not-due');

        store.update((s) => {
          s.notice = {
            version: NOTICE_VERSION,
            terminalShownAt: ago(30 * DAY),
            overlayShownAt: date,
          };
        });
        expect(await sendReportIfDue(context())).toBe('not-due');
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it('should not send when blockedUntil is not a date', async () => {
      makeDue();
      store.update((s) => void (s.blockedUntil = 'garbage'));

      expect(await sendReportIfDue(context())).toBe('not-due');
    });
  });

  describe('sending', () => {
    it('should make one plain POST to the collector', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      makeDue();
      const shown = buildReport(context());

      await sendReportIfDue(context());

      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://telemetry.domscribe.com/v1/report');
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
      });
      expect(timeout).toHaveBeenCalledWith(2000);
      expect(init?.signal).toBe(timeout.mock.results[0].value);
      expect(sentBody()).toEqual(shown);
    });

    it('should use the endpoint override', async () => {
      makeDue();
      const env = { DOMSCRIBE_TELEMETRY_ENDPOINT: 'http://127.0.0.1:1/x' };

      await sendReportIfDue(context({ env }));

      expect(fetchSpy.mock.calls[0][0]).toBe('http://127.0.0.1:1/x');
    });

    it('should send once for ten concurrent calls', async () => {
      makeDue();
      const contexts = [context(), context()];

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => sendReportIfDue(contexts[i % 2])),
      );

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(results.filter((r) => r === 'sent')).toHaveLength(1);
    });

    // The first now() call happens after the state is read and before the lock
    // is taken, so this runs what another process could do in that gap.
    const inTheGap = (action: () => void): TelemetryContext => {
      let calls = 0;
      return context({
        now: () => {
          if (calls++ === 0) action();
          return new Date(time);
        },
      });
    };

    it('should not send when the user opts out just before the claim', async () => {
      makeDue();

      const ctx = inTheGap(() => setTelemetryEnabled(false, context()));

      expect(await sendReportIfDue(ctx)).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should not send when a block lands just before the claim', async () => {
      makeDue();

      const ctx = inTheGap(() =>
        recordUsage({}, context({ env: { CI: '1' } })),
      );

      expect(await sendReportIfDue(ctx)).toBe('not-due');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should not send when the project opts out just before the claim', async () => {
      makeDue();
      const ctx = inTheGap(() =>
        writeFileSync(
          path.join(root, 'domscribe.config.json'),
          '{"telemetry": false}',
        ),
      );

      expect(await sendReportIfDue({ ...ctx, workspaceRoot: root })).toBe(
        'not-due',
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should not send twice when another relay claims first', async () => {
      makeDue();
      const ctx = inTheGap(() => {
        void sendReportIfDue(context());
        recordUsage({}, context());
      });

      expect(await sendReportIfDue(ctx)).toBe('not-due');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('should not send when the week cannot be claimed', async () => {
      makeDue();
      writeFileSync(path.join(configDir, 'telemetry.lock'), 'other');

      expect(await sendReportIfDue(context())).toBe('failed');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it.each<[string, typeof fetch]>([
      ['rejects', async () => Promise.reject(new Error('offline'))],
      [
        'times out',
        (_url, init) =>
          new Promise((_resolve, reject) => {
            const signal = init?.signal as AbortSignal;
            if (signal.aborted) reject(signal.reason);
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      ],
      [
        'throws',
        () => {
          throw new Error('sync');
        },
      ],
      ['gets a 500', async () => new Response(null, { status: 500 })],
    ])('should fail quietly and not retry when fetch %s', async (_, impl) => {
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
        AbortSignal.abort(new Error('timeout')),
      );
      const stdout = vi.spyOn(process.stdout, 'write');
      const stderr = vi.spyOn(process.stderr, 'write');
      fetchSpy.mockImplementation(impl);
      makeDue();

      expect(await sendReportIfDue(context())).toBe('failed');
      recordUsage({}, context());
      expect(await sendReportIfDue(context())).toBe('not-due');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
    });

    it('should not throw or send when the config directory is unusable', async () => {
      writeFileSync(configDir, 'a file');
      const ctx = context({ configDir: path.join(configDir, 'domscribe') });

      expect(() => recordUsage({ created: 1 }, ctx)).not.toThrow();
      expect(setTelemetryEnabled(false, ctx)).toBe(false);
      expect(await sendReportIfDue(ctx)).toBe('off');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('should not throw when the clock is broken', async () => {
      const ctx = context({ now: () => new Date(NaN) });

      expect(() => recordUsage({}, ctx)).not.toThrow();
      expect(buildReport(ctx)).toBeUndefined();
      expect(await sendReportIfDue(ctx)).toBe('not-due');
    });
  });

  describe('the report', () => {
    it('should not change its fields without a new notice', () => {
      const fields = Object.keys(TelemetryReportSchema.shape);

      expect(
        { noticeVersion: NOTICE_VERSION, fields },
        'The report changed. A new field needs a new NOTICE_VERSION, so that everyone is shown the notice again, and a release note. Then update this test.',
      ).toEqual({
        noticeVersion: 1,
        fields: [
          'schema',
          'version',
          'frameworks',
          'bundlers',
          'agents',
          'os',
          'node',
          'activeDays',
          'annotationsCreated',
          'annotationsResolved',
          'firstReportEver',
          'firstReportThisMonth',
        ],
      });
    });

    it('should be valid and empty before any usage', () => {
      const report = buildReport(context());

      expect(TelemetryReportSchema.parse(report)).toMatchObject({
        frameworks: [],
        bundlers: [],
        agents: [],
        activeDays: '0',
        annotationsCreated: '0',
        annotationsResolved: '0',
        firstReportEver: true,
        firstReportThisMonth: true,
      });
      expect(existsSync(stateFile)).toBe(false);
    });

    it('should combine usage into sorted lists and ranges', () => {
      recordUsage({ bundler: 'webpack', agent: 'Kiro', created: 4 }, context());
      recordUsage({ bundler: 'webpack', agent: 'codex' }, context());
      time += DAY;
      recordUsage({ bundler: 'turbopack', created: 3, resolved: 2 }, context());

      expect(buildReport(context())).toMatchObject({
        bundlers: ['turbopack', 'webpack'],
        agents: ['codex', 'kiro'],
        activeDays: '2-3',
        annotationsCreated: '6-20',
        annotationsResolved: '1-5',
      });
    });

    it('should report the bundler "other"', () => {
      recordUsage({ bundler: 'other' }, context());

      expect(buildReport(context())?.bundlers).toEqual(['other']);
    });

    it('should ignore unknown bundlers and invalid counts', () => {
      recordUsage(
        { bundler: 'acme-pack', created: NaN, resolved: -3 },
        context(),
      );

      expect(store.read()?.pending).toMatchObject({
        days: ['2027-01-04'],
        bundlers: [],
        created: 0,
        resolved: 0,
      });
    });

    it('should drop values that are not on the lists', () => {
      store.update((s) => {
        s.pending.frameworks = ['acme-secret', 'vue', 'vue'];
        s.pending.agents = ['acme-secret'];
      });

      expect(buildReport(context())).toMatchObject({
        frameworks: ['vue'],
        agents: [],
      });
    });

    it('should flag the first report ever and of each month', async () => {
      showNotice('2026-12-01T00:00:00.000Z');
      for (const day of ['2027-01-04', '2027-01-11', '2027-02-01']) {
        time = Date.parse(`${day}T12:00:00.000Z`);
        recordUsage({}, context());
        expect(await sendReportIfDue(context())).toBe('sent');
      }

      const bodies = [0, 1, 2].map(sentBody);
      expect(bodies.map((b) => b.firstReportThisMonth)).toEqual([
        true,
        false,
        true,
      ]);
      expect(bodies.map((b) => b.firstReportEver)).toEqual([
        true,
        false,
        false,
      ]);
    });

    it('should not leak project, path or agent names', async () => {
      const workspaceRoot = path.join(root, 'acme-secret-app');
      mkdirSync(workspaceRoot);
      writeFileSync(
        path.join(workspaceRoot, 'package.json'),
        JSON.stringify({
          name: 'acme-secret',
          dependencies: { next: '16', 'acme-secret-ui': '1' },
        }),
      );
      const ctx = context({ workspaceRoot });
      showNotice(ago(8 * DAY));
      recordUsage(
        { agent: 'acme-secret-agent', bundler: 'acme-secret-bundler' },
        ctx,
      );
      expect(readFileSync(stateFile, 'utf-8')).not.toMatch(/acme|secret/i);

      expect(await sendReportIfDue(ctx)).toBe('sent');

      expect(JSON.stringify(fetchSpy.mock.calls)).not.toMatch(/acme|secret/i);
      const body = TelemetryReportSchema.parse(sentBody());
      expect(body).toMatchObject({ frameworks: ['next'], agents: ['other'] });
    });
  });

  it('should not record usage when the user opts out just before the write', () => {
    let calls = 0;
    const now = () => {
      if (calls++ === 0) setTelemetryEnabled(false, context());
      return new Date(time);
    };

    recordUsage({ created: 1 }, context({ now }));

    expect(calls).toBeGreaterThan(0);
    expect(store.read()?.pending).toMatchObject({ days: [], created: 0 });
  });

  it('should not rewrite the state while blocked', () => {
    const ctx = context({ env: { CI: '1' } });
    recordUsage({}, ctx);
    const { ino, mtimeMs } = statSync(stateFile);

    recordUsage({}, ctx);

    expect(statSync(stateFile)).toMatchObject({ ino, mtimeMs });
  });
});
