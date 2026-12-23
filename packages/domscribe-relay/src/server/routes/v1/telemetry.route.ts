import { API_PATHS, DomscribeErrorCode, HTTP_STATUS } from '@domscribe/core';
import {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  HTTPMethods,
} from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import path from 'path';
import {
  TelemetryNoticeRequestBody,
  TelemetryNoticeRequestBodySchema,
  TelemetryNoticeResponse,
  TelemetryNoticeResponseSchema,
} from '../../../schema.js';
import {
  getOverlayNotice,
  recordOverlayNoticeShown,
  setTelemetryEnabled,
  type TelemetryContext,
} from '../../../telemetry/index.js';
import { RelayErrorResponse, RelayErrorResponseSchema } from '../../types.js';
import { ApiVersion, RelayRoute } from '../route.interface.js';

/** What this relay has already done, so the card cannot come back. */
class NoticeSession {
  shown = false;
}

const url = path.posix.join(
  API_PATHS.BASE.replace(':version', 'v1'),
  API_PATHS.TELEMETRY_NOTICE,
);

/** GET: should the overlay show its telemetry card? */
export class TelemetryNoticeGetRoute implements RelayRoute {
  apiPath = API_PATHS.TELEMETRY_NOTICE;
  method: HTTPMethods = 'GET';
  version: ApiVersion = 'v1';

  constructor(
    private readonly ctx: TelemetryContext,
    private readonly session: NoticeSession,
  ) {}

  static register({
    app,
    ctx,
    session,
  }: {
    app: FastifyInstance;
    ctx: TelemetryContext;
    session: NoticeSession;
  }): void {
    const route = new TelemetryNoticeGetRoute(ctx, session);
    app
      .withTypeProvider<ZodTypeProvider>()
      .route<{ Reply: TelemetryNoticeResponse }>({
        url,
        method: route.method,
        handler: route.handler.bind(route),
        schema: { response: { 200: TelemetryNoticeResponseSchema } },
      });
  }

  async handler(
    _request: FastifyRequest,
    reply: FastifyReply<{ Reply: TelemetryNoticeResponse }>,
  ) {
    const notice = this.session.shown
      ? { show: false, sent: false }
      : getOverlayNotice(this.ctx);
    return reply.status(HTTP_STATUS.OK).send(notice);
  }
}

/** POST: the card was shown, or the person turned telemetry off from it. */
export class TelemetryNoticePostRoute implements RelayRoute {
  apiPath = API_PATHS.TELEMETRY_NOTICE;
  method: HTTPMethods = 'POST';
  version: ApiVersion = 'v1';

  constructor(
    private readonly ctx: TelemetryContext,
    private readonly session: NoticeSession,
  ) {}

  static register({
    app,
    ctx,
    session,
  }: {
    app: FastifyInstance;
    ctx: TelemetryContext;
    session: NoticeSession;
  }): void {
    const route = new TelemetryNoticePostRoute(ctx, session);
    app.withTypeProvider<ZodTypeProvider>().route<{
      Body: TelemetryNoticeRequestBody;
      Reply: TelemetryNoticeResponse | RelayErrorResponse;
    }>({
      url,
      method: route.method,
      handler: route.handler.bind(route),
      schema: {
        body: TelemetryNoticeRequestBodySchema,
        response: {
          200: TelemetryNoticeResponseSchema,
          400: RelayErrorResponseSchema,
          500: RelayErrorResponseSchema,
        },
      },
    });
  }

  async handler(
    request: FastifyRequest<{ Body: TelemetryNoticeRequestBody }>,
    reply: FastifyReply<{
      Reply: TelemetryNoticeResponse | RelayErrorResponse;
    }>,
  ) {
    // Even if saving fails, this relay does not offer the card again.
    this.session.shown = true;

    if (request.body.action === 'shown') {
      recordOverlayNoticeShown(this.ctx);
    } else if (!setTelemetryEnabled(false, this.ctx)) {
      return reply.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).send({
        error: 'Could not turn telemetry off. Run: npx domscribe telemetry off',
        code: DomscribeErrorCode.DS_INTERNAL_ERROR,
      });
    }
    return reply.status(HTTP_STATUS.OK).send({ show: false });
  }
}

export function registerTelemetryNoticeRoutes(
  app: FastifyInstance,
  ctx: TelemetryContext,
): void {
  const session = new NoticeSession();
  TelemetryNoticeGetRoute.register({ app, ctx, session });
  TelemetryNoticePostRoute.register({ app, ctx, session });
}
