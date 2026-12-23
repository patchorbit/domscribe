import { existsSync } from 'node:fs';

import { RelayControl } from '../../lifecycle/relay-control.js';
import { createTelemetryHome } from '../../telemetry/__test-utils__/telemetry-home.js';
import { ServeCommand } from './serve.command.js';

vi.mock('../utils.js', () => ({
  getWorkspaceRoot: () => '/test/workspace',
}));

describe('serve in the foreground with a relay already running', () => {
  let home: ReturnType<typeof createTelemetryHome>;

  beforeEach(() => {
    home = createTelemetryHome();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(RelayControl.prototype, 'validateAndClear').mockResolvedValue({
      host: '127.0.0.1',
      port: 4318,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    home.cleanup();
  });

  const serve = () => ServeCommand.parseAsync([], { from: 'user' });

  it('should block sending when the environment says off', async () => {
    vi.stubEnv('DO_NOT_TRACK', '1');

    await serve();

    expect(home.store.read()?.blockedUntil).toBeDefined();
  });

  it('should save nothing otherwise', async () => {
    await serve();

    expect(existsSync(home.configDir)).toBe(false);
  });
});
