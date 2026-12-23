import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { defaultConfigDir, TelemetryStore } from './store.js';

// Real file system, with calls that a test can make fail.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    openSync: vi.fn(fs.openSync),
    renameSync: vi.fn(fs.renameSync),
  };
});

describe('TelemetryStore', () => {
  let root: string;
  let dir: string;
  let file: string;
  let lock: string;
  let store: TelemetryStore;

  const empty = {
    schema: 1,
    pending: {
      days: [],
      frameworks: [],
      bundlers: [],
      agents: [],
      created: 0,
      resolved: 0,
    },
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-store-'));
    dir = path.join(root, 'nested', 'domscribe');
    file = path.join(dir, 'telemetry.json');
    lock = path.join(dir, 'telemetry.lock');
    store = new TelemetryStore(dir);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('should treat a missing file as an empty state', () => {
    expect(store.read()).toEqual(empty);
    expect(existsSync(dir)).toBe(false);
  });

  it('should persist updates and leave no lock or temporary file', () => {
    expect(store.update((s) => void (s.pending.created += 2))).toBe(true);
    expect(store.update((s) => void (s.pending.created += 1))).toBe(true);

    expect(new TelemetryStore(dir).read()?.pending.created).toBe(3);
    expect(readdirSync(dir)).toEqual(['telemetry.json']);
  });

  it.skipIf(process.platform === 'win32')(
    'should make the file readable by its owner only',
    () => {
      store.update((s) => void (s.pending.created = 1));

      expect(statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  it('should not write when nothing changed', () => {
    expect(store.update(() => undefined)).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('should keep fields written by a newer version', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ ...empty, later: 'x' }));

    store.update((s) => void (s.pending.created = 1));

    expect(JSON.parse(readFileSync(file, 'utf-8')).later).toBe('x');
  });

  it.each([
    ['broken JSON', '{'],
    ['an empty file', ''],
    ['null', 'null'],
    ['another schema', JSON.stringify({ ...empty, schema: 2 })],
    ['a wrong enabled value', JSON.stringify({ ...empty, enabled: 'false' })],
    ['no pending counts', JSON.stringify({ schema: 1 })],
    [
      'a negative count',
      JSON.stringify({ ...empty, pending: { ...empty.pending, created: -1 } }),
    ],
    [
      'a fractional count',
      JSON.stringify({
        ...empty,
        pending: { ...empty.pending, resolved: 1.5 },
      }),
    ],
  ])('should not read or overwrite %s', (_name, content) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, content);

    expect(store.read()).toBeUndefined();
    expect(store.update((s) => void (s.pending.created = 1))).toBe(false);
    expect(readFileSync(file, 'utf-8')).toBe(content);
    expect(existsSync(lock)).toBe(false);
  });

  it('should replace an invalid file only when asked to', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, '{');

    const ok = store.update((s) => void (s.enabled = false), {
      replaceInvalid: true,
    });

    expect(ok).toBe(true);
    expect(store.read()).toEqual({ ...empty, enabled: false });
  });

  it('should reject an update that throws or makes the state invalid', () => {
    store.update((s) => void (s.pending.created = 1));

    expect(
      store.update(() => {
        throw new Error('boom');
      }),
    ).toBe(false);
    expect(store.update((s) => void (s.pending.created = -1))).toBe(false);
    expect(store.read()?.pending.created).toBe(1);
    expect(readdirSync(dir)).toEqual(['telemetry.json']);
  });

  it('should give up quickly while another process holds the lock', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lock, 'other');
    const wait = vi.spyOn(Atomics, 'wait'); // sleeping, not spinning
    const start = performance.now();

    expect(store.update((s) => void (s.pending.created = 1))).toBe(false);

    expect(performance.now() - start).toBeGreaterThanOrEqual(90);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(wait).toHaveBeenCalled();
    expect(wait.mock.calls.length).toBeLessThan(20);
    wait.mockRestore();
    expect(readFileSync(lock, 'utf-8')).toBe('other');
    expect(existsSync(file)).toBe(false);
  });

  it('should remove a lock older than 10 seconds', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lock, 'other');
    const old = new Date(Date.now() - 11_000);
    utimesSync(lock, old, old);

    expect(store.update((s) => void (s.pending.created = 1))).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('should replace a lock dated far in the future', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(lock, 'other');
    const future = new Date(Date.now() + 365 * 86_400_000);
    utimesSync(lock, future, future);

    expect(store.update((s) => void (s.pending.created = 1))).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  describe.each(['EPERM', 'EACCES'])('when Windows reports %s', (code) => {
    const fail = () => {
      throw Object.assign(new Error(code), { code });
    };

    beforeEach(() => {
      store = new TelemetryStore(dir, 'win32');
    });

    afterEach(() => {
      vi.mocked(openSync).mockReset();
      vi.mocked(renameSync).mockReset();
    });

    it('should retry creating the lock', () => {
      vi.mocked(openSync)
        .mockImplementationOnce(fail)
        .mockImplementationOnce(fail);

      expect(store.update((s) => void (s.pending.created = 1))).toBe(true);
      expect(store.read()?.pending.created).toBe(1);
    });

    it('should retry replacing the file', () => {
      vi.mocked(renameSync)
        .mockImplementationOnce(fail)
        .mockImplementationOnce(fail);

      expect(store.update((s) => void (s.pending.created = 1))).toBe(true);
      expect(store.read()?.pending.created).toBe(1);
      expect(readdirSync(dir)).toEqual(['telemetry.json']);
    });

    it('should give up and clean up if the file stays locked', () => {
      vi.mocked(renameSync).mockImplementation(fail);
      const start = performance.now();

      expect(store.update((s) => void (s.pending.created = 1))).toBe(false);

      expect(performance.now() - start).toBeLessThan(1000);
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  describe.each([
    ['linux', 'EPERM'],
    ['linux', 'EACCES'],
    ['darwin', 'EPERM'],
    ['darwin', 'EACCES'],
  ] as const)('when %s reports %s', (platform, code) => {
    const fail = () => {
      throw Object.assign(new Error(code), { code });
    };

    beforeEach(() => {
      store = new TelemetryStore(dir, platform);
    });

    afterEach(() => {
      vi.mocked(openSync).mockReset();
      vi.mocked(renameSync).mockReset();
    });

    it('should not retry creating the lock', () => {
      vi.mocked(openSync).mockClear().mockImplementationOnce(fail);

      expect(store.update((s) => void (s.pending.created = 1))).toBe(false);
      expect(openSync).toHaveBeenCalledTimes(1);
    });

    it('should not retry replacing the file', () => {
      vi.mocked(renameSync).mockClear().mockImplementationOnce(fail);

      expect(store.update((s) => void (s.pending.created = 1))).toBe(false);
      expect(renameSync).toHaveBeenCalledTimes(1);
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'should give up without waiting when the directory is not writable',
    () => {
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o500);
      const wait = vi.spyOn(Atomics, 'wait');

      expect(store.update((s) => void (s.pending.created = 1))).toBe(false);

      expect(wait).not.toHaveBeenCalled();
      wait.mockRestore();
      chmodSync(dir, 0o700);
    },
  );

  it('should not write or release after losing the lock', () => {
    const ok = store.update((s) => {
      s.pending.created = 1;
      writeFileSync(lock, 'other');
    });

    expect(ok).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(lock, 'utf-8')).toBe('other');
  });

  it('should fail quietly when the directory cannot be created', () => {
    writeFileSync(path.join(root, 'nested'), 'a file');

    expect(store.update((s) => void (s.pending.created = 1))).toBe(false);
    expect(store.read()).toBeUndefined();
  });
});

describe('defaultConfigDir', () => {
  const abs = path.resolve(tmpdir(), 'conf');

  it('should prefer an absolute XDG_CONFIG_HOME', () => {
    expect(defaultConfigDir({ XDG_CONFIG_HOME: abs })).toBe(
      path.join(abs, 'domscribe'),
    );
  });

  it('should use APPDATA on Windows only', () => {
    expect(defaultConfigDir({ APPDATA: abs }, 'win32')).toBe(
      path.join(abs, 'domscribe'),
    );
    expect(defaultConfigDir({ APPDATA: abs }, 'linux')).toBe(
      path.join(homedir(), '.config', 'domscribe'),
    );
  });

  it('should ignore an empty or relative XDG_CONFIG_HOME', () => {
    const home = path.join(homedir(), '.config', 'domscribe');

    expect(defaultConfigDir({ XDG_CONFIG_HOME: '' }, 'linux')).toBe(home);
    expect(defaultConfigDir({ XDG_CONFIG_HOME: 'x' }, 'linux')).toBe(home);
  });
});
