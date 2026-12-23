import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getTelemetryStatus } from './settings.js';
import { TelemetryStore } from './store.js';

describe('getTelemetryStatus', () => {
  let root: string;
  let configDir: string;
  let workspaceRoot: string;

  const status = (env: NodeJS.ProcessEnv = {}) =>
    getTelemetryStatus({ configDir, workspaceRoot, env });
  const off = (reason: string) => ({ on: false, reason });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-settings-'));
    configDir = path.join(root, 'config');
    workspaceRoot = path.join(root, 'repo', 'apps', 'web');
    mkdirSync(workspaceRoot, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('should be on by default', () => {
    expect(status()).toEqual({ on: true });
  });

  it.each(['0', 'false', 'off', 'OFF'])(
    'should be off for DOMSCRIBE_TELEMETRY=%s',
    (value) => {
      expect(status({ DOMSCRIBE_TELEMETRY: value })).toEqual(off('env'));
    },
  );

  it.each(['1', 'true', 'yes'])(
    'should be off for DO_NOT_TRACK=%s, even with DOMSCRIBE_TELEMETRY=1',
    (value) => {
      expect(status({ DO_NOT_TRACK: value, DOMSCRIBE_TELEMETRY: '1' })).toEqual(
        off('do-not-track'),
      );
    },
  );

  it.each(['', '0', 'false'])(
    'should stay on for DO_NOT_TRACK and CI set to "%s"',
    (value) => {
      expect(status({ DO_NOT_TRACK: value, CI: value })).toEqual({ on: true });
    },
  );

  it.each([
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'BUILDKITE',
    'CIRCLECI',
    'JENKINS_URL',
    'TF_BUILD',
    'TEAMCITY_VERSION',
    'CODEBUILD_BUILD_ID',
    'VERCEL',
    'NETLIFY',
  ])('should be off when %s is set', (name) => {
    expect(status({ [name]: '1' })).toEqual(off('ci'));
  });

  describe('project config', () => {
    const write = (dir: string, content: string) =>
      writeFileSync(path.join(dir, 'domscribe.config.json'), content);

    it('should be off when the config turns telemetry off', () => {
      write(workspaceRoot, '{"telemetry": false}');

      expect(status()).toEqual(off('project'));
    });

    it('should use a config in a parent directory', () => {
      write(path.join(root, 'repo'), '{"appRoot": "x", "telemetry": false}');

      expect(status()).toEqual(off('project'));
    });

    it('should use only the nearest config', () => {
      write(path.join(root, 'repo'), '{"telemetry": false}');
      write(workspaceRoot, '{"appRoot": "."}');

      expect(status()).toEqual({ on: true });
    });

    it.each([
      '{',
      '[]',
      'null',
      '{"telemetry": "false"}',
      '{"telemetry":null}',
    ])('should be off when the config is %s', (content) => {
      write(workspaceRoot, content);

      expect(status()).toEqual(off('unreadable'));
    });

    it('should be off when the config cannot be read', () => {
      mkdirSync(path.join(workspaceRoot, 'domscribe.config.json'));

      expect(status()).toEqual(off('unreadable'));
    });

    it('should not turn telemetry on over the user setting', () => {
      write(workspaceRoot, '{"telemetry": true}');
      new TelemetryStore(configDir).update((s) => void (s.enabled = false));

      expect(status()).toEqual(off('user'));
    });
  });

  it('should be off when the state file is invalid', () => {
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, 'telemetry.json'), '{');

    expect(status()).toEqual(off('unreadable'));
  });

  it('should report the first reason in the documented order', () => {
    writeFileSync(
      path.join(workspaceRoot, 'domscribe.config.json'),
      '{"telemetry": false}',
    );
    new TelemetryStore(configDir).update((s) => void (s.enabled = false));
    const env: NodeJS.ProcessEnv = {
      DOMSCRIBE_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
      CI: '1',
    };

    expect(status(env)).toEqual(off('env'));
    delete env['DOMSCRIBE_TELEMETRY'];
    expect(status(env)).toEqual(off('do-not-track'));
    delete env['DO_NOT_TRACK'];
    expect(status(env)).toEqual(off('ci'));
    delete env['CI'];
    expect(status(env)).toEqual(off('project'));
  });
});
