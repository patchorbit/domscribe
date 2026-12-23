/**
 * Telemetry notice HTTP handlers for Domscribe Relay
 */
import type { FastifyInstance } from 'fastify';
import type { TelemetryContext } from '../../telemetry/index.js';
import { registerTelemetryNoticeRoutes } from '../routes/index.js';

/**
 * Register telemetry notice routes on a Fastify instance
 */
export function registerTelemetryHandlers(
  app: FastifyInstance,
  ctx: TelemetryContext,
): void {
  /**
   * GET /api/v1/telemetry/notice
   * POST /api/v1/telemetry/notice
   */
  registerTelemetryNoticeRoutes(app, ctx);
}
