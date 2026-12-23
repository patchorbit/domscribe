import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { WS_EVENTS } from '@domscribe/core';
import WebSocket from 'ws';

import { createTelemetryHome } from '../telemetry/__test-utils__/telemetry-home.js';
import { createAnnotationInput, expectStatus } from './__test-utils__/setup.js';
import { createRelayServer } from './http-server.js';

type RelayServer = Awaited<ReturnType<typeof createRelayServer>>;

describe('relay usage counts', () => {
  let home: ReturnType<typeof createTelemetryHome>;
  let workspaceRoot: string;
  let server: RelayServer;
  let port: number;

  beforeEach(async () => {
    home = createTelemetryHome();
    workspaceRoot = mkdtempSync(path.join(tmpdir(), 'relay-usage-'));
    server = await createRelayServer({ workspaceRoot, port: 0, nonce: 'n' });
    ({ port } = await server.start());
  });

  afterEach(async () => {
    await server.stop();
    home.cleanup();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  const counts = () => {
    const { created, resolved } = home.store.read()?.pending ?? {};
    return { created, resolved };
  };
  async function create(): Promise<string> {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/v1/annotations',
      payload: createAnnotationInput(),
    });
    expectStatus(response, 201);
    const [annotation] = (await server.annotationService.list()).annotations;
    return annotation.metadata.id;
  }
  async function send(method: 'PATCH' | 'PUT', url: string, payload: object) {
    const response = await server.app.inject({ method, url, payload });
    expectStatus(response, 200);
  }
  const setStatus = (id: string, status: string) =>
    send('PUT', `/api/v1/annotations/${id}/status`, { status });

  it('should count an annotation when created and when processed', async () => {
    const id = await create();
    expect(counts()).toEqual({ created: 1, resolved: 0 });

    await setStatus(id, 'processing');
    expect(counts()).toEqual({ created: 1, resolved: 0 });

    await setStatus(id, 'processed');
    expect(counts()).toEqual({ created: 1, resolved: 1 });
  });

  it('should not count a processed annotation again when it is patched', async () => {
    const id = await create();
    await setStatus(id, 'processing');
    await setStatus(id, 'processed');

    await send('PATCH', `/api/v1/annotations/${id}`, {
      context: { userMessage: 'More detail' },
    });
    await server.annotationService.archive(id);

    expect(counts()).toEqual({ created: 1, resolved: 1 });
  });

  it('should not count failed annotations as resolved', async () => {
    const id = await create();
    await setStatus(id, 'processing');
    await setStatus(id, 'failed');

    expect(counts()).toEqual({ created: 1, resolved: 0 });
  });

  it('should not send the previous status to browsers', async () => {
    const id = await create();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const updated = new Promise((resolve) =>
      socket.on('message', (data) => {
        const message = JSON.parse(String(data));
        if (message.event === WS_EVENTS.ANNOTATION_UPDATED) resolve(message);
      }),
    );
    await new Promise((resolve) => socket.once('open', resolve));

    await setStatus(id, 'processing');

    expect(await updated).toEqual({
      event: WS_EVENTS.ANNOTATION_UPDATED,
      data: { id, status: 'processing' },
    });
    socket.close();
  });

  it('should count nothing when the project opted out', async () => {
    writeFileSync(
      path.join(workspaceRoot, 'domscribe.config.json'),
      '{"telemetry":false}',
    );

    await create();

    expect(counts()).toEqual({ created: 0, resolved: 0 });
  });

  it('should stop counting when the server stops', async () => {
    const { annotationService } = server;
    await server.stop();

    await annotationService.create({
      mode: 'element-click',
      interaction: { type: 'element-annotation' },
      context: { pageUrl: 'http://localhost', pageTitle: 'Test' },
    } as Parameters<typeof annotationService.create>[0]);

    expect(counts()).toEqual({ created: 0, resolved: 0 });
  });
});
