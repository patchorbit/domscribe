import { TargetsQueryRoute } from './routes/v1/targets-query.route.js';
/**
 * HTTP Server for Domscribe Relay
 *
 * Provides HTTP APIs for manifest resolution and annotation management.
 *
 * @module @domscribe/relay/server/http-server
 */
import Fastify, { type FastifyInstance, type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import {
  AnnotationStatusEnum,
  HTTP_STATUS,
  DEFAULT_CONFIG,
  DomscribeErrorCode,
  PATHS,
  WS_EVENTS,
} from '@domscribe/core';
import path from 'path';
import { ManifestReader } from '@domscribe/manifest';
import {
  AnnotationService,
  FileAnnotationStorage,
  VerifyService,
} from './services/index.js';
import {
  registerManifestHandlers,
  registerAnnotationHandlers,
  registerStatusHandler,
  registerHealthHandler,
  registerShutdownHandler,
  registerTelemetryHandlers,
} from './handlers/index.js';
import { createWSServer, type WSServer } from './ws-server.js';
import {
  QueryBySourceRoute,
  VerifyBaselineRoute,
  VerifyCheckRoute,
} from './routes/index.js';
import { registerRoute } from './routes/route.interface.js';
import {
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { recordUsage } from '../telemetry/index.js';
import { RELAY_VERSION } from '../version.js';
import { createRequestGuard } from './request-guard.js';

/**
 * Options for creating the relay server
 */
interface RelayServerOptions {
  /** Workspace root directory */
  workspaceRoot: string;
  /** HTTP port (default: 4318) */
  port?: number;
  /** Host to bind (default: '127.0.0.1') */
  host?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Nonce for the server */
  nonce: string;
  /** Max request body size in bytes (default: 10MB) */
  bodyLimit?: number;
  /** Browser origins allowed in addition to this machine's own */
  allowedOrigins?: readonly string[];
}

/**
 * Relay server instance
 */
interface RelayServer {
  /** Fastify app instance */
  app: FastifyInstance;
  /** WebSocket server */
  ws: WSServer;
  /** Annotation service */
  annotationService: AnnotationService;
  /** Manifest reader */
  manifestReader: ManifestReader;
  /** Start the server */
  start(): Promise<{ port: number; host: string }>;
  /** Stop the server */
  stop(): Promise<void>;
}

/**
 * Create a relay server instance
 */
export async function createRelayServer(
  options: RelayServerOptions,
): Promise<RelayServer> {
  const {
    workspaceRoot,
    port = DEFAULT_CONFIG.RELAY_PORT,
    host = DEFAULT_CONFIG.RELAY_HOST,
    debug = false,
    nonce,
    bodyLimit = DEFAULT_CONFIG.RELAY_BODY_LIMIT,
    allowedOrigins,
  } = options;

  // Track server start time for uptime calculation
  const startTime = Date.now();

  // Create Fastify instance
  const app = Fastify({
    bodyLimit,
    logger: debug
      ? {
          level: 'info',
          transport: {
            target: 'pino-pretty',
            options: { colorize: true },
          },
        }
      : false,
  });

  // Decorate the app with the nonce
  app.decorate('nonce', nonce);

  // Decorate the app with the relay version
  app.decorate('relayVersion', RELAY_VERSION);

  // Decorate the app with the workspace root
  app.decorate('workspaceRoot', workspaceRoot);

  // Set Zod compiler
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Refuse foreign web pages before any handler, CORS reply or WS upgrade runs
  const guard = createRequestGuard({ host, allowedOrigins });
  app.addHook('onRequest', async (request, reply) => {
    const { origin, host: hostHeader } = request.headers;
    if (
      guard.isAllowedHost(hostHeader) &&
      (origin === undefined || guard.isAllowedOrigin(origin))
    ) {
      return;
    }
    if (request.headers.upgrade) {
      // Node no longer manages an upgraded socket, so an open one would
      // otherwise outlive the refusal and block shutdown.
      reply.raw.once('finish', () => request.raw.socket.end());
    }
    return reply.status(HTTP_STATUS.FORBIDDEN).send({
      error:
        'Origin or host not allowed. Add it to the relay allowedOrigins option.',
      code: DomscribeErrorCode.DS_INVALID_INPUT,
    });
  });

  // Error handler. Set before the routes, which keep the handler they find.
  app.setErrorHandler((error: FastifyError, _request, reply) => {
    const statusCode = error.statusCode ?? HTTP_STATUS.INTERNAL_SERVER_ERROR;
    reply.status(statusCode).send({
      error: error.message,
      code: DomscribeErrorCode.DS_INTERNAL_ERROR,
      statusCode,
    });
  });

  // Register CORS plugin (origins are already restricted by the guard above)
  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // Create services
  const annotationStorage = new FileAnnotationStorage(
    path.join(workspaceRoot, PATHS.ANNOTATIONS_DIR),
  );
  const annotationService = new AnnotationService(annotationStorage);
  const manifestReader = new ManifestReader(workspaceRoot);

  // Initialize services
  await annotationService.initialize();
  manifestReader.initialize();

  // Register handlers — statusOptions.port is updated after listen() to reflect the bound port
  const statusOptions = { port, startTime };
  registerShutdownHandler(app);
  registerHealthHandler(app, manifestReader, annotationService);
  registerStatusHandler(app, manifestReader, annotationService, statusOptions);
  registerManifestHandlers(app, manifestReader);
  registerAnnotationHandlers(app, annotationService, manifestReader);
  registerTelemetryHandlers(app, { workspaceRoot });

  // Create WebSocket server
  const ws = await createWSServer({
    app,
    annotationService,
    manifestReader,
    debug,
  });

  // Count annotations for the anonymous usage report
  const unsubscribeUsage = annotationService.onEvent((event) => {
    if (event.type === WS_EVENTS.ANNOTATION_CREATED) {
      recordUsage({ created: 1 }, { workspaceRoot });
    } else if (
      event.data.status === AnnotationStatusEnum.PROCESSED &&
      // Editing an annotation that is already processed also emits an update.
      event.previousStatus !== undefined &&
      event.previousStatus !== AnnotationStatusEnum.PROCESSED
    ) {
      recordUsage({ resolved: 1 }, { workspaceRoot });
    }
  });

  // Register routes that depend on WebSocket server
  registerRoute(QueryBySourceRoute, { app, manifestReader, wsServer: ws });
  TargetsQueryRoute.register({ app, wsServer: ws });

  const verifyService = new VerifyService(ws, annotationService);
  registerRoute(VerifyBaselineRoute, { app, verifyService });
  registerRoute(VerifyCheckRoute, { app, verifyService });

  return {
    app,
    ws,
    annotationService,
    manifestReader,
    async start() {
      const address = await app.listen({ port, host });
      const url = new URL(address);

      if (debug) {
        console.log(
          `[domscribe-relay] Server started on http://${url.hostname}:${url.port}`,
        );
        console.log(
          `[domscribe-relay] WebSocket: ws://${url.hostname}:${url.port}/ws`,
        );
        console.log(
          `[domscribe-relay] Health: http://${url.hostname}:${url.port}/health`,
        );
        console.log(
          `[domscribe-relay] Status: http://${url.hostname}:${url.port}/status`,
        );
      }

      const boundPort = parseInt(url.port, 10);
      statusOptions.port = boundPort;

      return {
        port: boundPort,
        host: url.hostname,
      };
    },

    async stop() {
      unsubscribeUsage();
      ws.close();
      manifestReader.close();
      await app.close();
    },
  };
}
