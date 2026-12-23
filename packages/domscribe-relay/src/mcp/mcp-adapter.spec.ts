import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createTelemetryHome } from '../telemetry/__test-utils__/telemetry-home.js';
import { TelemetryStore } from '../telemetry/index.js';
import { McpAdapter, createMcpAdapter } from './mcp-adapter.js';

vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
  StdioServerTransport: class {},
}));

vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => {
  return {
    McpServer: class {
      server: {
        oninitialized?: () => void;
        getClientVersion: () => { name: string } | undefined;
      } = { getClientVersion: () => ({ name: 'claude-code' }) };
      registeredTools = new Map<string, unknown>();
      registeredPrompts = new Map<string, unknown>();

      registerTool(name: string, config: unknown, handler: unknown) {
        this.registeredTools.set(name, { config, handler });
      }

      registerPrompt(name: string, config: unknown, handler: unknown) {
        this.registeredPrompts.set(name, { config, handler });
      }

      async connect() {
        //
      }
      async close() {
        //
      }
    },
  };
});

vi.mock('../client/relay-http-client.js', () => ({
  RelayHttpClient: class {
    constructor(
      public host: string,
      public port: number,
    ) {}
  },
}));

function getServer(adapter: McpAdapter) {
  return (
    adapter as unknown as {
      server: {
        registeredTools: Map<string, unknown>;
        registeredPrompts: Map<string, unknown>;
      };
    }
  ).server;
}

describe('McpAdapter', () => {
  describe('active mode', () => {
    it('should register all 15 tools', () => {
      // Act
      const adapter = new McpAdapter({
        mode: 'active',
        workspaceRoot: '/test/workspace',
        relayHost: 'localhost',
        relayPort: 9876,
      });

      // Assert
      const server = getServer(adapter);
      expect(server.registeredTools.size).toBe(15);
      expect(server.registeredTools.has('domscribe.resolve')).toBe(true);
      expect(server.registeredTools.has('domscribe.resolve.batch')).toBe(true);
      expect(server.registeredTools.has('domscribe.manifest.stats')).toBe(true);
      expect(server.registeredTools.has('domscribe.manifest.query')).toBe(true);
      expect(server.registeredTools.has('domscribe.annotation.get')).toBe(true);
      expect(server.registeredTools.has('domscribe.annotation.list')).toBe(
        true,
      );
      expect(server.registeredTools.has('domscribe.annotation.process')).toBe(
        true,
      );
      expect(
        server.registeredTools.has('domscribe.annotation.updateStatus'),
      ).toBe(true);
      expect(server.registeredTools.has('domscribe.annotation.respond')).toBe(
        true,
      );
      expect(server.registeredTools.has('domscribe.annotation.search')).toBe(
        true,
      );
      expect(server.registeredTools.has('domscribe.status')).toBe(true);
      expect(server.registeredTools.has('domscribe.query.bySource')).toBe(true);
      expect(server.registeredTools.has('domscribe.targets.query')).toBe(true);
      expect(server.registeredTools.has('domscribe.verify.baseline')).toBe(
        true,
      );
      expect(server.registeredTools.has('domscribe.verify.afterEdit')).toBe(
        true,
      );
    });

    it('should register all 4 prompts', () => {
      // Act
      const adapter = new McpAdapter({
        mode: 'active',
        workspaceRoot: '/test/workspace',
        relayHost: 'localhost',
        relayPort: 9876,
      });

      // Assert
      const server = getServer(adapter);
      expect(server.registeredPrompts.size).toBe(4);
      expect(server.registeredPrompts.has('process_next')).toBe(true);
      expect(server.registeredPrompts.has('check_status')).toBe(true);
      expect(server.registeredPrompts.has('explore_component')).toBe(true);
      expect(server.registeredPrompts.has('find_annotations')).toBe(true);
    });

    it('should start and connect transport', async () => {
      const adapter = new McpAdapter({
        mode: 'active',
        workspaceRoot: '/test/workspace',
        relayHost: 'localhost',
        relayPort: 9876,
      });

      // Should not throw
      await adapter.start();
    });

    it('should close gracefully', async () => {
      const adapter = new McpAdapter({
        mode: 'active',
        workspaceRoot: '/test/workspace',
        relayHost: 'localhost',
        relayPort: 9876,
      });

      // Should not throw
      await adapter.close();
    });
  });

  describe('dormant mode', () => {
    it('should register only the status tool', () => {
      // Act
      const adapter = new McpAdapter({
        mode: 'dormant',
        cwd: '/home/user/some-project',
      });

      // Assert
      const server = getServer(adapter);
      expect(server.registeredTools.size).toBe(1);
      expect(server.registeredTools.has('domscribe.status')).toBe(true);
    });

    it('should register no prompts', () => {
      // Act
      const adapter = new McpAdapter({
        mode: 'dormant',
        cwd: '/home/user/some-project',
      });

      // Assert
      const server = getServer(adapter);
      expect(server.registeredPrompts.size).toBe(0);
    });

    it('should start and connect transport', async () => {
      const adapter = new McpAdapter({
        mode: 'dormant',
        cwd: '/home/user/some-project',
      });

      // Should not throw
      await adapter.start();
    });

    it('should close gracefully', async () => {
      const adapter = new McpAdapter({
        mode: 'dormant',
        cwd: '/home/user/some-project',
      });

      // Should not throw
      await adapter.close();
    });
  });
});

describe('agent telemetry', () => {
  let home: ReturnType<typeof createTelemetryHome>;

  beforeEach(() => {
    home = createTelemetryHome();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    home.cleanup();
  });

  const protocol = (adapter: McpAdapter) =>
    (
      adapter as unknown as {
        server: {
          server: { oninitialized?: () => void; getClientVersion: unknown };
        };
      }
    ).server.server;
  const start = async (workspaceRoot: string) => {
    const adapter = new McpAdapter({
      mode: 'active',
      workspaceRoot,
      relayHost: 'localhost',
      relayPort: 9876,
    });
    await adapter.start();
    return adapter;
  };

  it('should record the agent only after the client has initialized', async () => {
    const adapter = await start(home.configDir);
    expect(home.store.read()?.pending.agents).toEqual([]);

    protocol(adapter).oninitialized?.();

    expect(home.store.read()?.pending.agents).toEqual(['claude-code']);
  });

  it('should record an unnamed client as other', async () => {
    const adapter = await start(home.configDir);
    protocol(adapter).getClientVersion = () => undefined;

    protocol(adapter).oninitialized?.();

    expect(home.store.read()?.pending.agents).toEqual(['other']);
  });

  it('should record once per connection', async () => {
    const update = vi.spyOn(TelemetryStore.prototype, 'update');
    const adapter = await start(home.configDir);

    protocol(adapter).oninitialized?.();
    protocol(adapter).oninitialized?.();

    expect(update).toHaveBeenCalledTimes(1);
  });

  it('should respect the opt-out of the project', async () => {
    const app = mkdtempSync(path.join(tmpdir(), 'mcp-adapter-'));
    writeFileSync(
      path.join(app, 'domscribe.config.json'),
      '{"telemetry":false}',
    );

    protocol(await start(app)).oninitialized?.();

    expect(existsSync(home.configDir)).toBe(false);
    rmSync(app, { recursive: true, force: true });
  });

  it('should block sending when the environment says off', async () => {
    vi.stubEnv('DOMSCRIBE_TELEMETRY', '0');

    protocol(await start(home.configDir)).oninitialized?.();

    expect(home.store.read()?.blockedUntil).toBeDefined();
    expect(home.store.read()?.pending.agents).toEqual([]);
  });
});

describe('dormant mode telemetry', () => {
  let home: ReturnType<typeof createTelemetryHome>;

  beforeEach(() => {
    home = createTelemetryHome();
  });
  afterEach(() => {
    home.cleanup();
  });

  async function connect() {
    const adapter = new McpAdapter({ mode: 'dormant', cwd: tmpdir() });
    await adapter.start();
    (
      adapter as unknown as {
        server: { server: { oninitialized?: () => void } };
      }
    ).server.server.oninitialized?.();
  }

  it('should record nothing outside a Domscribe project', async () => {
    await connect();

    expect(existsSync(home.configDir)).toBe(false);
  });

  it('should still block sending when the environment says off', async () => {
    vi.stubEnv('DO_NOT_TRACK', '1');

    await connect();

    expect(home.store.read()?.blockedUntil).toBeDefined();
    expect(home.store.read()?.pending.days).toEqual([]);
  });
});

describe('createMcpAdapter', () => {
  it('should return an McpAdapter instance for active mode', () => {
    const adapter = createMcpAdapter({
      mode: 'active',
      workspaceRoot: '/test/workspace',
      relayHost: 'localhost',
      relayPort: 9876,
    });

    expect(adapter).toBeInstanceOf(McpAdapter);
  });

  it('should return an McpAdapter instance for dormant mode', () => {
    const adapter = createMcpAdapter({
      mode: 'dormant',
      cwd: '/tmp/test',
    });

    expect(adapter).toBeInstanceOf(McpAdapter);
  });
});
