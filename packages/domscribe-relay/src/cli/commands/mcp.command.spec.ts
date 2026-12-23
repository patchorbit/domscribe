/**
 * Runs the real `domscribe mcp` process with a real relay.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { RelayControl } from '../../lifecycle/relay-control.js';
import { createTelemetryHome } from '../../telemetry/__test-utils__/telemetry-home.js';

const ENTRY = fileURLToPath(new URL('../bin/mcp.ts', import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

describe('domscribe mcp', () => {
  let home: ReturnType<typeof createTelemetryHome>;
  let workspaceRoot: string;

  beforeEach(() => {
    home = createTelemetryHome();
    workspaceRoot = mkdtempSync(path.join(tmpdir(), 'domscribe-mcp-'));
    mkdirSync(path.join(workspaceRoot, '.domscribe'));
  });

  afterEach(async () => {
    await new RelayControl(workspaceRoot).stop();
    home.cleanup();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it('should record the agent and write only JSON-RPC to stdout', async () => {
    const child = spawn(process.execPath, [ENTRY, '--debug'], {
      cwd: workspaceRoot,
      env: { ...process.env, NODE_OPTIONS: `--import=${TSX}` },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const lines: string[] = [];
    createInterface({ input: child.stdout }).on('line', (line) =>
      lines.push(line),
    );
    const send = (message: object) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const reply = (count: number) =>
      vi.waitFor(() => expect(lines.length, stderr).toBe(count), 20_000);

    try {
      send({
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'claude-code', version: '1.0.0' },
        },
      });
      await reply(1);
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
      await reply(2);
    } finally {
      child.kill();
      await new Promise((resolve) => child.once('close', resolve));
    }

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ jsonrpc: '2.0', id: 1 }),
      expect.objectContaining({ jsonrpc: '2.0', id: 2 }),
    ]);
    const state = home.store.read();
    expect(state?.pending.agents).toEqual(['claude-code']);
    expect(state?.pending.bundlers).toEqual([]);
    // An agent session never shows the notice, so it never starts the clock.
    expect(state?.notice).toBeUndefined();
    expect(stderr).not.toContain('usage statistics');
  }, 30_000);
});
