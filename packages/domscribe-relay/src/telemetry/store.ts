/**
 * Telemetry state file, shared by every Domscribe process on this machine.
 * @module @domscribe/relay/telemetry/store
 */
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';

import { z } from 'zod';

const LOCK_WAIT_MS = 100;
const LOCK_RETRY_MS = 10;
const LOCK_STALE_MS = 10_000;

export interface TelemetryState {
  schema: 1;
  /** Set only when the user turned telemetry off on this machine. */
  enabled?: false;
  notice?: {
    version: number;
    terminalShownAt?: string;
    overlayShownAt?: string;
  };
  /** Nothing is sent before this time. */
  blockedUntil?: string;
  /** Usage since the last report. */
  pending: {
    days: string[];
    frameworks: string[];
    bundlers: string[];
    agents: string[];
    created: number;
    resolved: number;
  };
  lastReportedWeek?: string;
  lastReportedMonth?: string;
}

const CountSchema = z.number().int().nonnegative();

// Loose objects, so an older version keeps fields that a newer one added.
const TelemetryStateSchema: z.ZodType<TelemetryState> = z.looseObject({
  schema: z.literal(1),
  enabled: z.literal(false).optional(),
  notice: z
    .looseObject({
      version: z.number(),
      terminalShownAt: z.string().optional(),
      overlayShownAt: z.string().optional(),
    })
    .optional(),
  blockedUntil: z.string().optional(),
  pending: z.looseObject({
    days: z.array(z.string()),
    frameworks: z.array(z.string()),
    bundlers: z.array(z.string()),
    agents: z.array(z.string()),
    created: CountSchema,
    resolved: CountSchema,
  }),
  lastReportedWeek: z.string().optional(),
  lastReportedMonth: z.string().optional(),
});

export function emptyPending(): TelemetryState['pending'] {
  return {
    days: [],
    frameworks: [],
    bundlers: [],
    agents: [],
    created: 0,
    resolved: 0,
  };
}

/**
 * The user's Domscribe config directory.
 * @throws if there is no absolute home directory to fall back to
 */
export function defaultConfigDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  const xdg = env['XDG_CONFIG_HOME'];
  // The XDG specification says to ignore relative paths.
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'domscribe');

  const appData = env['APPDATA'];
  if (platform === 'win32' && appData) return path.join(appData, 'domscribe');

  const home = homedir();
  if (!path.isAbsolute(home)) throw new Error('No home directory');
  return path.join(home, '.config', 'domscribe');
}

/** Reads and updates the state file. No method throws. */
export class TelemetryStore {
  private readonly filePath: string;
  private readonly lockPath: string;

  constructor(
    private readonly configDir: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    this.filePath = path.join(configDir, 'telemetry.json');
    this.lockPath = path.join(configDir, 'telemetry.lock');
  }

  /** The state, empty if there is no file, `undefined` if it is unusable. */
  read(): TelemetryState | undefined {
    let content: string;
    try {
      content = readFileSync(this.filePath, 'utf-8');
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { schema: 1, pending: emptyPending() }
        : undefined;
    }
    try {
      return TelemetryStateSchema.safeParse(JSON.parse(content)).data;
    } catch {
      return undefined;
    }
  }

  /**
   * Change the state under a lock shared with other processes.
   *
   * @param replaceInvalid - Start from an empty state if the file is unusable.
   * Only for turning telemetry off; otherwise an unusable file is kept.
   * @returns `false` if the change was not saved
   */
  update(
    fn: (s: TelemetryState) => void,
    { replaceInvalid = false }: { replaceInvalid?: boolean } = {},
  ): boolean {
    const deadline = performance.now() + LOCK_WAIT_MS;
    let token: string | undefined;
    try {
      mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
      token = this.lock(deadline);
      if (!token) return false;

      const current = this.read();
      if (!current && !replaceInvalid) return false;
      const before = current && JSON.stringify(current);
      const state = current ?? { schema: 1, pending: emptyPending() };
      fn(state);

      const after = JSON.stringify(state);
      if (after === before) return true;
      if (!TelemetryStateSchema.safeParse(JSON.parse(after)).success) {
        return false;
      }
      return this.write(state, token, deadline);
    } catch {
      return false;
    } finally {
      if (token) this.unlock(token);
    }
  }

  /** Replace the file in one step, so readers never see partial content. */
  private write(
    state: TelemetryState,
    token: string,
    deadline: number,
  ): boolean {
    const tempPath = `${this.filePath}.${token}.tmp`;
    try {
      writeFileSync(tempPath, JSON.stringify(state, null, 2), {
        flag: 'wx',
        mode: 0o600,
      });
      const saved = retryUntil(deadline, () => {
        // If this process was paused, another may have taken the lock as stale.
        if (!this.ownsLock(token)) throw new Error('Lock lost');
        try {
          renameSync(tempPath, this.filePath);
          return true;
        } catch (error) {
          if (isTemporary(error, this.platform)) return undefined;
          throw error;
        }
      });
      if (saved) return true;
    } catch {
      // Clean up below.
    }
    removeQuietly(tempPath);
    return false;
  }

  /** @returns a token that proves ownership, or `undefined` after the wait */
  private lock(deadline: number): string | undefined {
    return retryUntil(deadline, () => {
      const token = this.tryLock();
      if (!token) this.removeStaleLock();
      return token;
    });
  }

  private tryLock(): string | undefined {
    let fd: number;
    try {
      fd = openSync(this.lockPath, 'wx', 0o600);
    } catch (error) {
      if (isTemporary(error, this.platform)) return undefined;
      throw error;
    }
    const token = randomUUID();
    try {
      writeFileSync(fd, token);
      return token;
    } catch (error) {
      removeQuietly(this.lockPath);
      throw error;
    } finally {
      closeSync(fd);
    }
  }

  private removeStaleLock(): void {
    try {
      // Absolute, because the clock may have moved back since it was created.
      const age = Math.abs(Date.now() - statSync(this.lockPath).mtimeMs);
      if (age > LOCK_STALE_MS) {
        unlinkSync(this.lockPath);
      }
    } catch {
      // Its owner released it first.
    }
  }

  private ownsLock(token: string): boolean {
    try {
      return readFileSync(this.lockPath, 'utf-8') === token;
    } catch {
      return false;
    }
  }

  private unlock(token: string): void {
    if (this.ownsLock(token)) removeQuietly(this.lockPath);
  }
}

function removeQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Nothing useful to do.
  }
}

/**
 * Whether trying again may help. Windows reports EPERM or EACCES for a file
 * that is being deleted, or replaced while another process reads it. On other
 * systems they mean the directory is not writable, so waiting is pointless.
 */
function isTemporary(error: unknown, platform: NodeJS.Platform): boolean {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'EEXIST') return true;
  return platform === 'win32' && (code === 'EPERM' || code === 'EACCES');
}

/** Try at least once, until there is a result or the deadline has passed. */
function retryUntil<T>(
  deadline: number,
  attempt: () => T | undefined,
): T | undefined {
  for (;;) {
    const result = attempt();
    if (result !== undefined) return result;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return undefined;
    sleep(Math.min(LOCK_RETRY_MS, remaining));
  }
}

/** Block this thread without using the CPU. */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
