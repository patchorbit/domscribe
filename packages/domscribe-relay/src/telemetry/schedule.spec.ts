import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { scheduleReports } from './schedule.js';
import { TelemetryStore } from './store.js';
import { NOTICE_VERSION, recordUsage } from './telemetry.js';

const DAY = 86_400_000;

describe('scheduleReports', () => {
  let configDir: string;
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    vi.useFakeTimers({
      now: Date.parse('2027-01-04T12:00:00.000Z'),
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    configDir = mkdtempSync(path.join(tmpdir(), 'domscribe-schedule-'));
    fetchSpy = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(configDir, { recursive: true, force: true });
  });

  function makeDue() {
    const terminalShownAt = new Date(Date.now() - 7 * DAY).toISOString();
    new TelemetryStore(configDir).update((s) => {
      s.notice = { version: NOTICE_VERSION, terminalShownAt };
    });
    recordUsage({}, { configDir, env: {} });
  }

  it('should check after 30 seconds and then every hour', async () => {
    makeDue();
    const stop = scheduleReports({ configDir, env: {}, fetch: fetchSpy });

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 7 * DAY);
    recordUsage({}, { configDir, env: {} });
    await vi.advanceTimersByTimeAsync(3_600_000 - 1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should use DOMSCRIBE_TELEMETRY_DELAY_MS for the first check only', async () => {
    makeDue();
    const env = { DOMSCRIBE_TELEMETRY_DELAY_MS: '100' };
    const stop = scheduleReports({ configDir, env, fetch: fetchSpy });

    await vi.advanceTimersByTimeAsync(99);
    expect(fetchSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 7 * DAY);
    recordUsage({}, { configDir, env: {} });
    await vi.advanceTimersByTimeAsync(3_600_000 - 1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    stop();
  });

  it('should not let the delay shorten the 7 days after the notice', async () => {
    const terminalShownAt = new Date(Date.now() - 6 * DAY).toISOString();
    new TelemetryStore(configDir).update((s) => {
      s.notice = { version: NOTICE_VERSION, terminalShownAt };
    });
    recordUsage({}, { configDir, env: {} });
    const env = { DOMSCRIBE_TELEMETRY_DELAY_MS: '0' };

    const stop = scheduleReports({ configDir, env, fetch: fetchSpy });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(fetchSpy).not.toHaveBeenCalled();
    stop();
  });

  it.each(['', ' ', '-1', '1.5', '1e3', 'soon', 'Infinity', '2147483648'])(
    'should wait the normal 30 seconds if the delay is %j',
    async (delay) => {
      makeDue();
      const env = { DOMSCRIBE_TELEMETRY_DELAY_MS: delay };
      const stop = scheduleReports({ configDir, env, fetch: fetchSpy });

      await vi.advanceTimersByTimeAsync(29_999);
      expect(fetchSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      stop();
    },
  );

  it('should not check after it was stopped', async () => {
    makeDue();
    const stop = scheduleReports({ configDir, env: {}, fetch: fetchSpy });

    stop();
    await vi.advanceTimersByTimeAsync(DAY);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should not keep the process alive', async () => {
    const timers: NodeJS.Timeout[] = [];
    const { setTimeout, setInterval } = globalThis;
    const keep = <T extends NodeJS.Timeout>(timer: T) => {
      timers.push(timer);
      return timer;
    };
    const timeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((fn: () => void, ms: number) =>
        keep(setTimeout(fn, ms))) as typeof globalThis.setTimeout);
    const intervalSpy = vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation(((fn: () => void, ms: number) =>
        keep(setInterval(fn, ms))) as typeof globalThis.setInterval);

    const stop = scheduleReports({ configDir, env: { CI: '1' } });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(timers).toHaveLength(2);
    expect(timers.map((timer) => timer.hasRef())).toEqual([false, false]);
    stop();
    timeoutSpy.mockRestore();
    intervalSpy.mockRestore();
  });
});
