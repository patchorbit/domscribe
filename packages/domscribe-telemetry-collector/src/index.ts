/**
 * AWS Lambda entry point.
 * @module @domscribe/telemetry-collector
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';

import { createHandler } from './handler.js';
import { DynamoTelemetryStorage } from './storage.js';

const { TABLE_NAME } = process.env;
if (!TABLE_NAME) throw new Error('TABLE_NAME is not set');

export const handler = createHandler(
  new DynamoTelemetryStorage(new DynamoDBClient({}), TABLE_NAME),
);
