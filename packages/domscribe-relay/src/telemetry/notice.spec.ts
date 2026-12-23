import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

import {
  getOverlayNotice,
  NOTICE_TEXT,
  recordOverlayNoticeShown,
  showTelemetryNotice,
} from './notice.js';
import { TelemetryStore } from './store.js';
import {
  NOTICE_VERSION,
  recordUsage,
  sendReportIfDue,
  stopSendingIfEnvironmentOff,
} from './telemetry.js';

const DAY = 86_400_000;
const SPEC_NOTICE = `[domscribe] Domscribe collects anonymous usage statistics.
            No code, file paths, project names or IDs. Nothing has been sent yet.
            See the exact data:  npx domscribe telemetry show
            Turn it off:         npx domscribe telemetry off
            Details:             https://domscribe.com/telemetry
`;

const NOTICE_AFTER_REPORT = SPEC_NOTICE.replace(
  ' Nothing has been sent yet.',
  '',
);

function terminal({ isTTY = true, fail = false } = {}) {
  let text = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      if (fail) return callback(new Error('EIO'));
      text += chunk;
      callback();
    },
  });
  return Object.assign(stream as unknown as NodeJS.WriteStream, {
    isTTY,
    text: () => text,
  });
}

describe('showTelemetryNotice', () => {
  let root: string;
  let configDir: string;
  let store: TelemetryStore;
  let time: number;

  const context = (extra: Parameters<typeof showTelemetryNotice>[0] = {}) => ({
    configDir,
    env: {},
    now: () => new Date(time),
    ...extra,
  });
  const iso = (ms = time) => new Date(ms).toISOString();

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-notice-'));
    configDir = path.join(root, 'config');
    store = new TelemetryStore(configDir);
    time = Date.parse('2027-01-04T12:00:00.000Z');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('should print the approved text once and record when', () => {
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(true);
    time += DAY;
    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(NOTICE_TEXT).toBe(SPEC_NOTICE);
    expect(stream.text()).toBe(NOTICE_TEXT);
    expect(store.read()?.notice).toEqual({
      version: NOTICE_VERSION,
      terminalShownAt: iso(time - DAY),
    });
  });

  it.each([
    ['only the overlay card was shown', { version: NOTICE_VERSION }],
    ['an older notice was shown', { version: NOTICE_VERSION - 1 }],
  ])(
    'should not say that nothing was sent after a report, when %s',
    (_name, notice) => {
      const shownAt = iso(time - 8 * DAY);
      store.update((s) => {
        s.notice = { ...notice, overlayShownAt: shownAt };
        s.lastReportedWeek = '2026-W53';
      });
      const stream = terminal();

      const shown = showTelemetryNotice(context({ stream }));

      expect(shown).toBe(true);
      expect(stream.text()).toBe(NOTICE_AFTER_REPORT);
      expect(stream.text()).not.toContain('Nothing has been sent');
    },
  );

  it('should not say that nothing was sent if a report goes out just before printing', () => {
    const stream = terminal();
    const realUpdate = TelemetryStore.prototype.update;
    vi.spyOn(TelemetryStore.prototype, 'update').mockImplementationOnce(
      function (this: TelemetryStore, fn, options) {
        const saved = realUpdate.call(this, fn, options);
        // A relay reports between the first update and the one that prints.
        realUpdate.call(this, (s) => void (s.lastReportedWeek = '2026-W53'));
        return saved;
      },
    );

    showTelemetryNotice(context({ stream }));

    expect(stream.text()).toBe(NOTICE_AFTER_REPORT);
  });

  it('should use stderr by default and never stdout', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    // stdout may share this class, so check which stream it was called on.
    const write = vi
      .spyOn(Object.getPrototypeOf(process.stderr), 'write')
      .mockReturnValue(true);
    const { isTTY } = process.stderr;
    process.stderr.isTTY = true;
    try {
      expect(showTelemetryNotice(context())).toBe(true);
    } finally {
      process.stderr.isTTY = isTTY;
    }

    expect(write.mock.calls.map(([text]) => text)).toEqual([NOTICE_TEXT]);
    expect(write.mock.contexts[0]).toBe(process.stderr);
    expect(stdout).not.toHaveBeenCalled();
  });

  it('should do nothing when the stream is not a terminal', () => {
    const stream = terminal({ isTTY: false });

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
    expect(existsSync(configDir)).toBe(false);
  });

  it('should do nothing when the user turned telemetry off', () => {
    store.update((s) => void (s.enabled = false));
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
    expect(store.read()?.notice).toBeUndefined();
  });

  it('should do nothing when the project turned telemetry off', () => {
    const workspaceRoot = path.join(root, 'app');
    mkdirSync(workspaceRoot);
    writeFileSync(
      path.join(workspaceRoot, 'domscribe.config.json'),
      '{"telemetry":false}',
    );
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream, workspaceRoot }))).toBe(false);

    expect(stream.text()).toBe('');
    expect(existsSync(configDir)).toBe(false);
  });

  it('should print nothing but block sending when the environment says off', () => {
    const stream = terminal();

    expect(
      showTelemetryNotice(context({ stream, env: { DO_NOT_TRACK: '1' } })),
    ).toBe(false);

    expect(stream.text()).toBe('');
    expect(store.read()?.notice).toBeUndefined();
    expect(store.read()?.blockedUntil).toBe(iso(time + 8 * DAY));
  });

  it('should show a newer notice again and restart the 7 days', async () => {
    store.update((s) => {
      s.notice = {
        version: NOTICE_VERSION - 1,
        terminalShownAt: iso(time - 30 * DAY),
        overlayShownAt: iso(time - 30 * DAY),
      };
    });
    recordUsage({ created: 1 }, context());
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(true);

    expect(stream.text()).toBe(NOTICE_TEXT);
    expect(store.read()?.notice).toEqual({
      version: NOTICE_VERSION,
      terminalShownAt: iso(),
    });
    time += 7 * DAY - 1;
    expect(await sendReportIfDue(context({ fetch }))).toBe('not-due');
    time += 1;
    expect(await sendReportIfDue(context({ fetch }))).toBe('sent');
  });

  it('should leave the notice of a newer Domscribe version alone', () => {
    const notice = { version: NOTICE_VERSION + 1, terminalShownAt: iso() };
    store.update((s) => void (s.notice = notice));
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
    expect(store.read()?.notice).toEqual(notice);
  });

  it('should keep the time the overlay showed the same notice', () => {
    const overlayShownAt = iso(time - DAY);
    store.update(
      (s) => void (s.notice = { version: NOTICE_VERSION, overlayShownAt }),
    );

    expect(showTelemetryNotice(context({ stream: terminal() }))).toBe(true);

    expect(store.read()?.notice).toEqual({
      version: NOTICE_VERSION,
      overlayShownAt,
      terminalShownAt: iso(),
    });
  });

  it('should not print if another process shows it first', () => {
    const stream = terminal();
    const realUpdate = TelemetryStore.prototype.update;
    vi.spyOn(TelemetryStore.prototype, 'update').mockImplementationOnce(
      function (this: TelemetryStore, fn, options) {
        // The other process is done just before this one gets the lock.
        realUpdate.call(this, (s) => {
          s.notice = { version: NOTICE_VERSION, terminalShownAt: iso() };
        });
        return realUpdate.call(this, fn, options);
      },
    );

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
  });

  it('should print nothing when the config directory cannot be created', () => {
    writeFileSync(configDir, 'a file');
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'should print nothing when the config directory is not writable',
    () => {
      mkdirSync(configDir, { mode: 0o500 });
      const stream = terminal();

      expect(showTelemetryNotice(context({ stream }))).toBe(false);

      expect(stream.text()).toBe('');
      chmodSync(configDir, 0o700);
    },
  );

  it('should print nothing when the state cannot be saved', () => {
    // The lock can be created, but replacing the state file fails.
    mkdirSync(path.join(configDir, 'telemetry.json'), { recursive: true });
    vi.spyOn(TelemetryStore.prototype, 'read').mockReturnValue({
      schema: 1,
      pending: {
        days: [],
        frameworks: [],
        bundlers: [],
        agents: [],
        created: 0,
        resolved: 0,
      },
    });
    const stream = terminal();

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(stream.text()).toBe('');
  });

  it('should reach the stream even if its write was patched', () => {
    const stream = terminal();
    const elsewhere = terminal();
    // `nuxt dev` patches stderr like this, to send the text to stdout.
    stream.write = (text: string | Uint8Array) => elsewhere.write(text);

    expect(showTelemetryNotice(context({ stream }))).toBe(true);

    expect(stream.text()).toBe(NOTICE_TEXT);
    expect(elsewhere.text()).toBe('');
  });

  it('should not count the notice as shown when printing throws', () => {
    const stream = terminal();
    vi.spyOn(Writable.prototype, 'write').mockImplementation(() => {
      throw new Error('closed');
    });

    expect(showTelemetryNotice(context({ stream }))).toBe(false);

    expect(store.read()?.notice?.terminalShownAt).toBeUndefined();
  });

  it('should survive a terminal that reports an error later', async () => {
    const stream = terminal({ fail: true });
    const uncaught = vi.fn();
    process.on('uncaughtException', uncaught);

    showTelemetryNotice(context({ stream }));
    await new Promise((resolve) => setImmediate(resolve));

    process.off('uncaughtException', uncaught);
    expect(uncaught).not.toHaveBeenCalled();
  });

  describe('while an environment off switch blocks sending', () => {
    type Context = ReturnType<typeof context>;
    const channels: [string, (ctx: Context) => boolean][] = [
      [
        'terminal notice',
        (ctx) => showTelemetryNotice({ ...ctx, stream: terminal() }),
      ],
      ['overlay card', (ctx) => getOverlayNotice(ctx).show],
      [
        'overlay clock',
        (ctx) => {
          recordOverlayNoticeShown(ctx);
          return store.read()?.notice?.overlayShownAt !== undefined;
        },
      ],
    ];

    it.each(channels)(
      'should hold back the %s until the block has passed',
      (_name, isShown) => {
        // Seen by the dev server, but not by a relay that an agent started.
        stopSendingIfEnvironmentOff(context({ env: { DO_NOT_TRACK: '1' } }));

        const atOnce = isShown(context());
        time += 8 * DAY - 1;
        const justBefore = isShown(context());
        const noticeWhileBlocked = store.read()?.notice;
        time += 1;
        const afterwards = isShown(context());

        expect(atOnce).toBe(false);
        expect(justBefore).toBe(false);
        expect(noticeWhileBlocked).toBeUndefined();
        expect(afterwards).toBe(true);
      },
    );

    it.each(channels)(
      'should hold back the %s when the end of the block is not a date',
      (_name, isShown) => {
        store.update((s) => void (s.blockedUntil = 'garbage'));

        const shown = isShown(context());

        expect(shown).toBe(false);
        expect(store.read()?.notice).toBeUndefined();
      },
    );

    it.each(channels)(
      'should hold back the %s if the block lands just before the update',
      (_name, isShown) => {
        const realUpdate = TelemetryStore.prototype.update;
        vi.spyOn(TelemetryStore.prototype, 'update').mockImplementationOnce(
          function (this: TelemetryStore, fn, options) {
            realUpdate.call(
              this,
              (s) => void (s.blockedUntil = iso(time + 8 * DAY)),
            );
            return realUpdate.call(this, fn, options);
          },
        );

        const shown = isShown(context());

        expect(shown).toBe(false);
        expect(store.read()?.notice).toBeUndefined();
      },
    );

    it('should not print if the block lands between saving and printing', () => {
      const stream = terminal();
      const realUpdate = TelemetryStore.prototype.update;
      vi.spyOn(TelemetryStore.prototype, 'update').mockImplementationOnce(
        function (this: TelemetryStore, fn, options) {
          const saved = realUpdate.call(this, fn, options);
          stopSendingIfEnvironmentOff(context({ env: { DO_NOT_TRACK: '1' } }));
          return saved;
        },
      );

      const shown = showTelemetryNotice(context({ stream }));

      expect(shown).toBe(false);
      expect(stream.text()).toBe('');
    });

    it('should not lead to a report on day 8', async () => {
      const fetch = vi.fn(async () => new Response(null, { status: 204 }));
      stopSendingIfEnvironmentOff(context({ env: { DO_NOT_TRACK: '1' } }));
      recordOverlayNoticeShown(context());
      recordUsage({ created: 1 }, context());
      time += 8 * DAY;

      const result = await sendReportIfDue(context({ fetch }));

      expect(result).toBe('not-due');
      expect(fetch).not.toHaveBeenCalled();
    });
  });
});
