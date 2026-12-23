/**
 * Integration tests for /api/v1/telemetry/notice
 *
 * Uses a real relay with its telemetry state in a temporary directory.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createTelemetryHome } from '../../../telemetry/__test-utils__/telemetry-home.js';
import { NOTICE_VERSION } from '../../../telemetry/index.js';
import { createRelayServer } from '../../http-server.js';

const URL_PATH = '/api/v1/telemetry/notice';

describe('/api/v1/telemetry/notice', () => {
  let home: ReturnType<typeof createTelemetryHome>;
  let workspaceRoot: string;
  let server: Awaited<ReturnType<typeof createRelayServer>>;

  beforeEach(async () => {
    home = createTelemetryHome();
    workspaceRoot = mkdtempSync(path.join(tmpdir(), 'relay-notice-'));
    server = await createRelayServer({ workspaceRoot, port: 0, nonce: 'n' });
  });

  afterEach(async () => {
    await server.stop();
    home.cleanup();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  const get = (headers?: Record<string, string>) =>
    server.app.inject({ method: 'GET', url: URL_PATH, headers });
  const post = (payload: unknown, headers?: Record<string, string>) =>
    server.app.inject({ method: 'POST', url: URL_PATH, payload, headers });

  describe('GET', () => {
    it('should show the card when telemetry is on and it has not been shown', async () => {
      const response = await get();
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ show: true, sent: false });
    });

    it('should report whether a report was already sent', async () => {
      home.store.update((s) => void (s.lastReportedWeek = '2026-W50'));
      expect((await get()).json()).toEqual({ show: true, sent: true });
    });

    it('should not show the card again after it was shown', async () => {
      expect((await post({ action: 'shown' })).json()).toEqual({ show: false });
      expect((await get()).json().show).toBe(false);
    });

    it('should show the card even if only the terminal notice was shown', async () => {
      const terminalShownAt = '2026-12-01T00:00:00.000Z';
      home.store.update(
        (s) => void (s.notice = { version: NOTICE_VERSION, terminalShownAt }),
      );
      expect((await get()).json().show).toBe(true);
    });

    it('should show the card again for a newer notice version', async () => {
      home.store.update(
        (s) =>
          void (s.notice = {
            version: NOTICE_VERSION - 1,
            overlayShownAt: '2026-12-01T00:00:00.000Z',
          }),
      );
      expect((await get()).json().show).toBe(true);
    });

    it('should not show the card when a newer Domscribe showed a newer notice', async () => {
      home.store.update(
        (s) => void (s.notice = { version: NOTICE_VERSION + 1 }),
      );
      expect((await get()).json().show).toBe(false);
    });

    it('should not show the card after telemetry was turned off', async () => {
      home.store.update((s) => void (s.enabled = false));
      expect((await get()).json()).toEqual({ show: false, sent: false });
    });

    it('should not show the card when the project opted out', async () => {
      writeFileSync(
        path.join(workspaceRoot, 'domscribe.config.json'),
        JSON.stringify({ telemetry: false }),
      );
      expect((await get()).json().show).toBe(false);
    });

    it('should not show the card when the environment turns telemetry off', async () => {
      vi.stubEnv('DOMSCRIBE_TELEMETRY', '0');
      expect((await get()).json().show).toBe(false);
    });

    it('should not show the card when the state is unreadable', async () => {
      home.store.update(() => undefined);
      writeFileSync(path.join(home.configDir, 'telemetry.json'), '{nope');
      expect((await get()).json().show).toBe(false);
    });

    it.skipIf(process.getuid?.() === 0)(
      'should not show the card when the state cannot be saved',
      async () => {
        home.store.update(() => undefined);
        chmodSync(home.configDir, 0o500);
        try {
          expect((await get()).json().show).toBe(false);
        } finally {
          chmodSync(home.configDir, 0o700);
        }
      },
    );

    it('should refuse a foreign origin', async () => {
      const response = await get({ origin: 'https://evil.example' });
      expect(response.statusCode).toBe(403);
    });
  });

  describe('POST', () => {
    it('should record the time the card was shown and keep the terminal date', async () => {
      const terminalShownAt = '2026-12-01T00:00:00.000Z';
      home.store.update(
        (s) => void (s.notice = { version: NOTICE_VERSION, terminalShownAt }),
      );
      expect((await post({ action: 'shown' })).statusCode).toBe(200);
      const { notice } = home.store.read() ?? {};
      expect(notice?.terminalShownAt).toBe(terminalShownAt);
      expect(notice?.overlayShownAt).toBeDefined();
    });

    it('should move an older notice to the current version', async () => {
      home.store.update(
        (s) =>
          void (s.notice = {
            version: NOTICE_VERSION - 1,
            terminalShownAt: '2026-12-01T00:00:00.000Z',
          }),
      );
      await post({ action: 'shown' });
      const { notice } = home.store.read() ?? {};
      expect(notice?.version).toBe(NOTICE_VERSION);
      expect(notice?.terminalShownAt).toBeUndefined();
      expect(notice?.overlayShownAt).toBeDefined();
    });

    it('should not record a newer notice version as shown by this one', async () => {
      home.store.update(
        (s) => void (s.notice = { version: NOTICE_VERSION + 1 }),
      );
      await post({ action: 'shown' });
      expect(home.store.read()?.notice).toEqual({
        version: NOTICE_VERSION + 1,
      });
    });

    it('should not record anything when telemetry is off', async () => {
      home.store.update((s) => void (s.enabled = false));
      await post({ action: 'shown' });
      expect(home.store.read()?.notice).toBeUndefined();
    });

    it('should turn telemetry off and empty the pending data', async () => {
      home.store.update((s) => void s.pending.days.push('2026-12-01'));
      const response = await post({ action: 'off' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ show: false });
      const state = home.store.read();
      expect(state?.enabled).toBe(false);
      expect(state?.pending.days).toEqual([]);
    });

    it('should refuse to turn telemetry on', async () => {
      home.store.update((s) => void (s.enabled = false));
      const response = await post({ action: 'on' });
      expect(response.statusCode).toBe(400);
      expect(home.store.read()?.enabled).toBe(false);
    });

    it('should refuse a missing action', async () => {
      expect((await post({})).statusCode).toBe(400);
    });

    it('should refuse a foreign origin and leave the state unchanged', async () => {
      const headers = { origin: 'https://evil.example' };
      expect((await post({ action: 'off' }, headers)).statusCode).toBe(403);
      expect((await post({ action: 'shown' }, headers)).statusCode).toBe(403);
      const state = home.store.read();
      expect(state?.enabled).toBeUndefined();
      expect(state?.notice).toBeUndefined();
    });

    it.skipIf(process.getuid?.() === 0)(
      'should return an error when telemetry could not be turned off',
      async () => {
        home.store.update(() => undefined);
        chmodSync(home.configDir, 0o500);
        try {
          const response = await post({ action: 'off' });
          expect(response.statusCode).toBe(500);
          expect(response.json().error).toContain(
            'npx domscribe telemetry off',
          );
        } finally {
          chmodSync(home.configDir, 0o700);
        }
      },
    );

    it.skipIf(process.getuid?.() === 0)(
      'should not offer the card again after shown even if it could not be saved',
      async () => {
        home.store.update(() => undefined);
        // Saved fine for the check on GET, then the directory becomes read-only.
        expect((await get()).json().show).toBe(true);
        chmodSync(home.configDir, 0o500);
        try {
          expect((await post({ action: 'shown' })).statusCode).toBe(200);
          expect((await get()).json().show).toBe(false);
        } finally {
          chmodSync(home.configDir, 0o700);
        }
      },
    );
  });
});
