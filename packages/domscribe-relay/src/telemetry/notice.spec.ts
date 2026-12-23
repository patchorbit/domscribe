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

import { NOTICE_TEXT, showTelemetryNotice } from './notice.js';
import { TelemetryStore } from './store.js';
import { NOTICE_VERSION, sendReportIfDue, recordUsage } from './telemetry.js';

const DAY = 86_400_000;
const SPEC_NOTICE = `[domscribe] Domscribe collects anonymous usage statistics.
            No code, file paths, project names or IDs. Nothing has been sent yet.
            See the exact data:  npx domscribe telemetry show
            Turn it off:         npx domscribe telemetry off
            Details:             https://domscribe.com/telemetry
`;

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

  it('should use stderr by default and never stdout', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { isTTY } = process.stderr;
    process.stderr.isTTY = true;
    try {
      expect(showTelemetryNotice(context())).toBe(true);
    } finally {
      process.stderr.isTTY = isTTY;
    }

    expect(stderr.mock.calls.map(([text]) => text)).toEqual([NOTICE_TEXT]);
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

  it('should print to the stream even if a logger has wrapped it', () => {
    const stream = terminal();
    const toStdout = vi.fn();
    // What Nuxt's logger, consola, does to stderr.
    Object.assign(stream, { __write: stream.write, write: toStdout });

    expect(showTelemetryNotice(context({ stream }))).toBe(true);

    expect(stream.text()).toBe(NOTICE_TEXT);
    expect(toStdout).not.toHaveBeenCalled();
  });

  it('should not count the notice as shown when printing throws', () => {
    const stream = terminal();
    stream.write = () => {
      throw new Error('closed');
    };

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
});
