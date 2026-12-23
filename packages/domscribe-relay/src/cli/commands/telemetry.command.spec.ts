import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TelemetryReportSchema } from '@domscribe/core';

import type { TelemetryContext } from '../../telemetry/index.js';
import { NOTICE_VERSION } from '../../telemetry/index.js';
import { getWorkspaceRoot } from '../utils.js';
import { createTelemetryCommand } from './telemetry.command.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const iso = (time: number) => new Date(time).toISOString();

describe('telemetry command', () => {
  let root: string;
  let configDir: string;
  let stateFile: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-telemetry-cli-'));
    configDir = path.join(root, 'config');
    mkdirSync(configDir);
    stateFile = path.join(configDir, 'telemetry.json');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function state(extra: Record<string, unknown> = {}) {
    writeFileSync(
      stateFile,
      JSON.stringify({
        schema: 1,
        pending: {
          days: [],
          frameworks: [],
          bundlers: [],
          agents: [],
          created: 0,
          resolved: 0,
        },
        ...extra,
      }),
    );
  }

  async function run(
    args: string[],
    ctx: Partial<TelemetryContext> = {},
  ): Promise<{ out: string; err: string; exitCode?: number }> {
    let out = '';
    let err = '';
    const cmd = createTelemetryCommand(() => ({
      configDir,
      env: {},
      now: () => new Date(NOW),
      ...ctx,
    }));
    for (const c of [cmd, ...cmd.commands]) {
      c.exitOverride();
      c.configureOutput({
        writeOut: (text) => void (out += text),
        writeErr: (text) => void (err += text),
      });
    }
    try {
      await cmd.parseAsync(args, { from: 'user' });
      return { out, err };
    } catch (error) {
      return { out, err, exitCode: (error as { exitCode: number }).exitCode };
    }
  }

  describe('status', () => {
    it('says it is on', async () => {
      expect((await run(['status'])).out).toBe('Telemetry is on.\n');
    });

    it.each([
      [{ DOMSCRIBE_TELEMETRY: '0' }, 'DOMSCRIBE_TELEMETRY is set'],
      [{ DO_NOT_TRACK: '1' }, 'DO_NOT_TRACK is set'],
      [{ CI: 'true' }, 'running in CI'],
    ])('explains an environment switch %j', async (env, reason) => {
      expect((await run(['status'], { env })).out).toBe(
        `Telemetry is off: ${reason}.\n`,
      );
    });

    it('explains the project setting', async () => {
      writeFileSync(
        path.join(root, 'domscribe.config.json'),
        '{ "telemetry": false }',
      );
      const result = await run(['status'], { workspaceRoot: root });
      expect(result.out).toBe(
        'Telemetry is off: turned off in domscribe.config.json.\n',
      );
    });

    it('explains the machine setting', async () => {
      state({ enabled: false });
      expect((await run(['status'])).out).toBe(
        'Telemetry is off: turned off on this machine.\n',
      );
    });

    it('explains unreadable settings', async () => {
      writeFileSync(stateFile, 'nope');
      expect((await run(['status'])).out).toBe(
        'Telemetry is off: settings could not be read.\n',
      );
    });
  });

  describe('show', () => {
    const json = (out: string) => TelemetryReportSchema.parse(JSON.parse(out));

    it('prints only the report on stdout, even when off', async () => {
      const result = await run(['show'], { env: { DO_NOT_TRACK: '1' } });
      json(result.out);
      expect(result.err).toContain(
        'Nothing will be sent: telemetry is off (DO_NOT_TRACK is set).',
      );
    });

    it('prints a valid empty report and says so when state is unreadable', async () => {
      writeFileSync(stateFile, 'nope');
      const result = await run(['show']);
      expect(json(result.out).activeDays).toBeDefined();
      expect(result.err).toContain('Settings could not be read');
      expect(result.err).toContain(
        'telemetry is off (settings could not be read)',
      );
    });

    const notice = (shownAt: number) => ({
      notice: { version: NOTICE_VERSION, terminalShownAt: iso(shownAt) },
    });
    const usage = {
      pending: {
        days: ['2026-12-20'],
        frameworks: [],
        bundlers: [],
        agents: [],
        created: 0,
        resolved: 0,
      },
    };

    it.each([
      ['no notice yet', {}, 'the notice has not been shown'],
      [
        'waiting for the notice period',
        notice(NOW - 2 * DAY),
        'before 2026-12-27 (UTC)',
      ],
      [
        'blocked by an environment switch',
        {
          ...notice(NOW - 30 * DAY),
          ...usage,
          blockedUntil: iso(NOW + 3 * DAY),
        },
        'until 2026-12-25 (UTC), because an environment off switch',
      ],
      [
        'already reported this week',
        {
          ...notice(NOW - 30 * DAY),
          ...usage,
          lastReportedWeek: '2026-W52',
        },
        'a report was already sent this week',
      ],
      ['no usage', notice(NOW - 30 * DAY), 'there is no usage to report'],
      [
        'due',
        { ...notice(NOW - 30 * DAY), ...usage },
        'would be sent the next time a relay runs',
      ],
    ])('says when it would be sent: %s', async (_name, extra, text) => {
      state(extra);
      const result = await run(['show']);
      json(result.out);
      expect(result.err).toContain(text);
    });
  });

  describe('off', () => {
    it('turns telemetry off and deletes unsent data', async () => {
      state({
        pending: {
          days: ['2026-12-20'],
          frameworks: ['next'],
          bundlers: [],
          agents: [],
          created: 4,
          resolved: 1,
        },
      });
      const result = await run(['off']);
      expect(result.out).toBe(
        'Telemetry is off on this machine. Unsent data was deleted.\n',
      );
      expect(result.exitCode).toBeUndefined();
      expect((await run(['status'])).out).toBe(
        'Telemetry is off: turned off on this machine.\n',
      );
      const saved = JSON.parse(
        (await import('node:fs')).readFileSync(stateFile, 'utf-8'),
      );
      expect(saved.pending.days).toEqual([]);
    });

    it('works when the state file is damaged', async () => {
      writeFileSync(stateFile, 'nope');
      const result = await run(['off']);
      expect(result.exitCode).toBeUndefined();
      expect(result.out).toContain('Telemetry is off on this machine');
    });

    it('works when the project config is invalid', async () => {
      writeFileSync(path.join(root, 'domscribe.config.json'), '{ nope');
      const result = await run(['off'], { workspaceRoot: root });
      expect(result.exitCode).toBeUndefined();
    });

    it('exits 1 and suggests the environment variable if it cannot save', async () => {
      const result = await run(['off'], {
        configDir: path.join(root, 'missing', 'x', '\0bad'),
      });
      expect(result.exitCode).toBe(1);
      expect(result.err).toContain('DOMSCRIBE_TELEMETRY=0');
    });
  });

  describe('on', () => {
    it('reverses off', async () => {
      await run(['off']);
      const result = await run(['on']);
      expect(result.out).toBe('Telemetry is on.\n');
    });

    it('says telemetry is still off when another switch is set', async () => {
      const result = await run(['on'], { env: { DO_NOT_TRACK: '1' } });
      expect(result.out).toBe('Telemetry is still off: DO_NOT_TRACK is set.\n');
    });

    it('does not clear blockedUntil', async () => {
      const blockedUntil = iso(NOW + 3 * DAY);
      state({ enabled: false, blockedUntil });
      await run(['on']);
      const saved = JSON.parse(
        (await import('node:fs')).readFileSync(stateFile, 'utf-8'),
      );
      expect(saved.blockedUntil).toBe(blockedUntil);
      expect(saved.enabled).toBeUndefined();
    });

    it('exits 1 and explains the fix when the state file is damaged', async () => {
      writeFileSync(stateFile, 'nope');
      const result = await run(['on']);
      expect(result.exitCode).toBe(1);
      expect(result.err).toContain('domscribe telemetry off');
    });
  });

  describe('workspace root without appRoot', () => {
    it('is skipped, so a repository-root config does not hide apps/web', () => {
      writeFileSync(
        path.join(root, 'domscribe.config.json'),
        JSON.stringify({ telemetry: false }),
      );
      const web = path.join(root, 'apps', 'web');
      mkdirSync(path.join(web, '.domscribe'), { recursive: true });
      const cwd = vi.spyOn(process, 'cwd');
      try {
        cwd.mockReturnValue(root);
        expect(getWorkspaceRoot()).toBeUndefined();
        cwd.mockReturnValue(web);
        expect(getWorkspaceRoot()).toBe(web);
      } finally {
        cwd.mockRestore();
      }
    });
  });
});
