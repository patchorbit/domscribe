/**
 * Handles `POST /v1/report` and `GET /v1/totals`.
 *
 * Only the route, the body and its encoding are read from a request. The
 * caller's IP address and headers are never read, stored or logged.
 *
 * @module @domscribe/telemetry-collector/handler
 */
import {
  isoWeek,
  TelemetryReportSchema,
  type Nullable,
  type TelemetryReport,
} from '@domscribe/core';
import type {
  APIGatewayProxyHandlerV2,
  APIGatewayProxyStructuredResultV2,
} from 'aws-lambda';

import type { TelemetryStorage } from './storage.js';
import { publishTotals } from './suppression.js';

const MAX_BODY_BYTES = 2048;
const TOTALS_MAX_AGE_SECONDS = 3600;

/**
 * Raw reports expire this many days after the Monday of the week they arrived.
 * DynamoDB deletes expired items within a few days, and 13 months is at least
 * 393 days, so this leaves over a week to spare.
 */
const RETENTION_DAYS = 385;

export interface Logger {
  error(message: string): void;
}

export function createHandler(
  storage: TelemetryStorage,
  now: () => Date = () => new Date(),
  logger: Logger = console,
): APIGatewayProxyHandlerV2 {
  let cachedTotals: Nullable<{ body: string; expiresAt: number }> = null;

  async function saveReport(
    body: string | undefined,
    isBase64Encoded: boolean,
  ): Promise<APIGatewayProxyStructuredResultV2> {
    const report = parseReport(body, isBase64Encoded);
    if (!report) return { statusCode: 400 };

    const date = now();
    await storage.save(
      report,
      isoWeek(date),
      date.toISOString().slice(0, 7),
      expiryOf(date),
    );
    return { statusCode: 204 };
  }

  async function getTotals(): Promise<APIGatewayProxyStructuredResultV2> {
    const date = now();
    const time = date.getTime();
    if (!cachedTotals || cachedTotals.expiresAt <= time) {
      const totals = publishTotals(await storage.totals(), date);
      cachedTotals = {
        body: JSON.stringify({ totals }),
        expiresAt: time + TOTALS_MAX_AGE_SECONDS * 1000,
      };
    }

    return {
      statusCode: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, max-age=${TOTALS_MAX_AGE_SECONDS}`,
        // Public data. Reports have no such header, so web pages cannot use it.
        'access-control-allow-origin': '*',
      },
      body: cachedTotals.body,
    };
  }

  return async ({ routeKey, body, isBase64Encoded }) => {
    try {
      if (routeKey === 'POST /v1/report') {
        return await saveReport(body, isBase64Encoded);
      }
      if (routeKey === 'GET /v1/totals') return await getTotals();
      return { statusCode: 404 };
    } catch (error: unknown) {
      // The error's message can contain request details, so only log its name.
      const name = error instanceof Error ? error.name : 'unknown error';
      logger.error(`Telemetry storage failed: ${name}`);
      return { statusCode: 503 };
    }
  };
}

function parseReport(
  body: string | undefined,
  isBase64Encoded: boolean,
): Nullable<TelemetryReport> {
  if (!body) return null;
  // Do not decode a body that is already too long. Base64 adds a third.
  const maxLength = isBase64Encoded
    ? Math.ceil(MAX_BODY_BYTES / 3) * 4
    : MAX_BODY_BYTES;
  if (body.length > maxLength) return null;

  const bytes = Buffer.from(body, isBase64Encoded ? 'base64' : 'utf8');
  if (bytes.length > MAX_BODY_BYTES) return null;

  try {
    const result = TelemetryReportSchema.safeParse(
      JSON.parse(bytes.toString('utf8')),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * Seconds since 1970. Counted from the start of the week, because an exact
 * expiry would reveal when the report arrived.
 */
function expiryOf(date: Date): number {
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return (
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - daysSinceMonday + RETENTION_DAYS,
    ) / 1000
  );
}
