import { mkdtempSync, rmSync } from 'fs';
import { networkInterfaces, tmpdir } from 'os';
import path from 'path';
import { WebSocket } from 'ws';
import { createRelayServer } from './http-server.js';
import { createRequestGuard } from './request-guard.js';
import { createAnnotationInput } from './__test-utils__/setup.js';

describe('createRequestGuard', () => {
  const guard = createRequestGuard({
    host: '127.0.0.1',
    allowedOrigins: ['http://MyApp.test:3000/', 'tauri://localhost'],
  });

  it.each([
    'http://localhost:5173',
    'https://localhost',
    'http://app.localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
    'http://0.0.0.0:3000',
    'http://myapp.test:3000',
    'tauri://localhost',
  ])('should allow origin %s', (origin) => {
    expect(guard.isAllowedOrigin(origin)).toBe(true);
  });

  it.each([
    'https://evil.example',
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example',
    'http://evillocalhost',
    'http://myapp.test:4000',
    'http://203.0.113.7:3000',
    'chrome-extension://localhost',
    'null',
    '',
  ])('should reject origin %j', (origin) => {
    expect(guard.isAllowedOrigin(origin)).toBe(false);
  });

  it('should allow origins served from this machine’s own addresses', () => {
    const own = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry?.family === 'IPv4');
    if (!own) return;

    expect(guard.isAllowedOrigin(`http://${own.address}:3000`)).toBe(true);
  });

  it.each([
    '127.0.0.1:4318',
    'localhost:4318',
    '[::1]:4318',
    'myapp.test:4318',
  ])('should allow host %s', (host) => {
    expect(guard.isAllowedHost(host)).toBe(true);
  });

  it.each(['evil.example:4318', 'localhost.evil.example', '', undefined])(
    'should reject host %j',
    (host) => {
      expect(guard.isAllowedHost(host)).toBe(false);
    },
  );
});

describe('relay server request guard', () => {
  let workspaceRoot: string;
  let server: Awaited<ReturnType<typeof createRelayServer>>;
  let port: number;

  beforeEach(async () => {
    workspaceRoot = mkdtempSync(path.join(tmpdir(), 'relay-guard-'));
    server = await createRelayServer({
      workspaceRoot,
      port: 0,
      nonce: 'secret-nonce',
      allowedOrigins: ['http://myapp.test:3000'],
    });
    ({ port } = await server.start());
  });

  afterEach(async () => {
    await server.stop();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it('should refuse reads from a foreign origin without CORS headers', async () => {
    const response = await server.app.inject({
      url: '/health',
      headers: { origin: 'https://evil.example' },
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.body).not.toContain('secret-nonce');
  });

  it('should refuse foreign writes before they reach the queue', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/v1/annotations',
      headers: { origin: 'https://evil.example' },
      payload: createAnnotationInput(),
    });

    expect(response.statusCode).toBe(403);
    expect((await server.annotationService.list()).total).toBe(0);
  });

  it('should refuse preflights from a foreign origin', async () => {
    const response = await server.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/annotations',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('should refuse a rebound DNS name', async () => {
    const response = await server.app.inject({
      url: '/health',
      headers: { host: `evil.example:${port}` },
    });

    expect(response.statusCode).toBe(403);
  });

  it.each(['http://localhost:5173', 'http://myapp.test:3000'])(
    'should serve %s with CORS headers',
    async (origin) => {
      const response = await server.app.inject({
        url: '/health',
        headers: { origin },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
    },
  );

  it('should serve non-browser clients that send no origin', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/health`);

    expect(response.status).toBe(200);
  });

  it.each([
    ['https://evil.example', 'refused'],
    ['http://localhost:5173', 'open'],
  ])('should treat a WebSocket from %s as %s', async (origin, expected) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });

    const outcome = await new Promise((resolve) => {
      socket.on('open', () => resolve('open'));
      socket.on('error', () => resolve('refused'));
    });
    socket.terminate();

    expect(outcome).toBe(expected);
  });
});
