import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Command } from 'commander';

import { TelemetryStore, type TelemetryContext } from '../telemetry/index.js';
import { createProgram } from './program.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const BLOCKED_UNTIL = new Date(NOW + 8 * DAY).toISOString();

describe('program', () => {
  let root: string;
  let configDir: string;
  let store: TelemetryStore;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'domscribe-program-'));
    configDir = path.join(root, 'config');
    store = new TelemetryStore(configDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  /** Run a command, and return what the program printed. */
  async function run(
    args: string[],
    ctx: TelemetryContext = {},
    prepare: (program: Command) => void = () => undefined,
  ): Promise<string> {
    let output = '';
    const program = createProgram(() => ({
      configDir,
      env: { DO_NOT_TRACK: '1' },
      now: () => new Date(NOW),
      workspaceRoot: root,
      ...ctx,
    }));
    prepare(program);
    for (const command of withSubcommands(program)) {
      command.exitOverride().configureOutput({
        writeOut: (text) => void (output += text),
        writeErr: (text) => void (output += text),
      });
    }
    await program.parseAsync(args, { from: 'user' });
    return output;
  }

  const withSubcommands = (command: Command): Command[] => [
    command,
    ...command.commands.flatMap(withSubcommands),
  ];
  /** Only the hook is tested here, so no command does its real work. */
  const withoutActions = (program: Command) => {
    for (const command of withSubcommands(program)) {
      if (command.commands.length === 0) command.action(() => undefined);
    }
  };

  it.each([
    ['serve'],
    ['stop'],
    ['status'],
    ['mcp'],
    ['init'],
    ['issue inspect packet.json'],
    ['issue export ann_1 --expected a --observed b'],
    ['telemetry status'],
    ['telemetry show'],
    ['telemetry on'],
    ['telemetry off'],
  ])(
    'should stop sending on this machine when `%s` sees an environment off switch',
    async (line) => {
      const output = await run(line.split(' '), {}, withoutActions);

      expect(store.read()?.blockedUntil).toBe(BLOCKED_UNTIL);
      expect(output).toBe('');
    },
  );

  it('should cover a command that is added later', async () => {
    const action = vi.fn();

    await run(['later'], {}, (program) =>
      program.addCommand(new Command('later').action(action)),
    );

    expect(action).toHaveBeenCalledOnce();
    expect(store.read()?.blockedUntil).toBe(BLOCKED_UNTIL);
  });

  it('should save nothing when no environment switch is set', async () => {
    await run(['telemetry', 'status'], { env: {} });

    expect(existsSync(configDir)).toBe(false);
  });

  it('should save the block only once', async () => {
    const update = vi.spyOn(TelemetryStore.prototype, 'update');

    await run(['telemetry', 'status']);
    await run(['telemetry', 'show']);

    expect(update).toHaveBeenCalledOnce();
  });

  it('should run the command as usual when the block cannot be saved', async () => {
    writeFileSync(configDir, 'a file');

    const output = await run(['telemetry', 'status']);

    expect(output).toMatch(/^Telemetry is off: .+\n$/);
  });

  it('should keep the block through `telemetry off` and `on`', async () => {
    const off = await run(['telemetry', 'off']);
    const saved = store.read();
    const on = await run(['telemetry', 'on']);

    expect(off).toBe(
      'Telemetry is off on this machine. Unsent data was deleted.\n',
    );
    expect(saved).toMatchObject({
      enabled: false,
      blockedUntil: BLOCKED_UNTIL,
    });
    expect(on).toBe('Telemetry is still off: DO_NOT_TRACK is set.\n');
    expect(store.read()?.enabled).toBeUndefined();
    expect(store.read()?.blockedUntil).toBe(BLOCKED_UNTIL);
  });

  it('should explain in `show` that the switch is set, then that it was seen', async () => {
    const during = await run(['telemetry', 'show']);
    const afterwards = await run(['telemetry', 'show'], { env: {} });

    expect(during).toContain('telemetry is off (DO_NOT_TRACK is set)');
    expect(afterwards).toContain(
      'until 2026-12-30 (UTC), because an environment off switch',
    );
  });
});
