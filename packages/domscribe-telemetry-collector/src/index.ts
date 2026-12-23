/**
 * AWS Lambda entry point.
 * @module @domscribe/telemetry-collector
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';

import { createHandler } from './handler.js';
import { DynamoTelemetryStorage, parseVersionList } from './storage.js';

const { TABLE_NAME, KNOWN_VERSIONS } = process.env;
if (!TABLE_NAME) throw new Error('TABLE_NAME is not set');

export const handler = createHandler(
  new DynamoTelemetryStorage(
    new DynamoDBClient({}),
    TABLE_NAME,
    parseVersionList(KNOWN_VERSIONS),
  ),
);
