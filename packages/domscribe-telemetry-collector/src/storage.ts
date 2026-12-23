/**
 * Stores reports and running totals in one DynamoDB table.
 *
 * | pk              | sk         | Contents                                   |
 * | --------------- | ---------- | ------------------------------------------ |
 * | `report#<uuid>` | `report`   | One raw report. Deleted by `expiresAt`.    |
 * | `totals#week`   | `2026-W52` | One number per counted value. Kept.        |
 * | `totals#month`  | `2026-12`  | The same, from first reports of the month. |
 *
 * @module @domscribe/telemetry-collector/storage
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  QueryCommand,
  TransactionCanceledException,
  TransactWriteItemsCommand,
  type AttributeValue,
  type DynamoDBClient,
  type TransactWriteItem,
} from '@aws-sdk/client-dynamodb';
import type { TelemetryReport } from '@domscribe/core';

const WEEKS_PK = 'totals#week';
const MONTHS_PK = 'totals#month';
const MAX_WEEKS = 104;
const MAX_MONTHS = 24;

const MAX_ATTEMPTS = 5;
const MAX_RETRY_DELAY_MS = 100;

/** Counts for one week (`2026-W52`) or month (`2026-12`). */
export interface PeriodTotals {
  readonly period: string;
  readonly counts: Record<string, number>;
}

export interface TelemetryStorage {
  /** `expiresAt` is in seconds since 1970. */
  save(
    report: TelemetryReport,
    week: string,
    month: string,
    expiresAt: number,
  ): Promise<void>;
  /** The latest weeks, then the latest months, newest first. */
  totals(): Promise<PeriodTotals[]>;
}

export class DynamoTelemetryStorage implements TelemetryStorage {
  constructor(
    private readonly client: DynamoDBClient,
    private readonly tableName: string,
  ) {}

  async save(
    report: TelemetryReport,
    week: string,
    month: string,
    expiresAt: number,
  ): Promise<void> {
    // Random, so it says nothing about the sender or the time of arrival.
    const key = randomUUID();
    const names = countedNames(report);

    const items: TransactWriteItem[] = [
      {
        Put: {
          TableName: this.tableName,
          Item: {
            pk: { S: `report#${key}` },
            sk: { S: 'report' },
            report: { S: JSON.stringify(report) },
            week: { S: week },
            month: { S: month },
            expiresAt: { N: String(expiresAt) },
          },
        },
      },
      this.addOneToEach(names, WEEKS_PK, week),
    ];
    if (report.firstReportThisMonth) {
      items.push(this.addOneToEach(names, MONTHS_PK, month));
    }

    await this.write(items, key);
  }

  async totals(): Promise<PeriodTotals[]> {
    const [weeks, months] = await Promise.all([
      this.latest(WEEKS_PK, MAX_WEEKS),
      this.latest(MONTHS_PK, MAX_MONTHS),
    ]);
    return [...weeks, ...months];
  }

  private addOneToEach(
    names: string[],
    pk: string,
    period: string,
  ): TransactWriteItem {
    return {
      Update: {
        TableName: this.tableName,
        Key: { pk: { S: pk }, sk: { S: period } },
        UpdateExpression: `ADD ${names.map((_, i) => `#c${i} :one`).join(', ')}`,
        ExpressionAttributeNames: Object.fromEntries(
          names.map((name, i) => [`#c${i}`, name]),
        ),
        ExpressionAttributeValues: { ':one': { N: '1' } },
      },
    };
  }

  /**
   * Reports that arrive together update the same totals, and DynamoDB cancels
   * all but one. The SDK does not retry that, and neither does the sender.
   *
   * @remarks The same token on every attempt means a report counts only once.
   */
  private async write(items: TransactWriteItem[], token: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.client.send(
          new TransactWriteItemsCommand({
            TransactItems: items,
            ClientRequestToken: token,
          }),
        );
        return;
      } catch (error: unknown) {
        if (attempt === MAX_ATTEMPTS || !isConflict(error)) throw error;
        await sleep(Math.random() * MAX_RETRY_DELAY_MS);
      }
    }
  }

  private async latest(pk: string, limit: number): Promise<PeriodTotals[]> {
    // One page, on purpose: it holds 1 MB, which is far more than real totals
    // need. If fake reports ever fill it, the oldest periods are left out.
    const { Items = [] } = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': { S: pk } },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return Items.map(toPeriodTotals);
  }
}

/** Every value in a report, except `schema`, as the name of a counter. */
function countedNames(report: TelemetryReport): string[] {
  return [
    'active',
    ...(report.firstReportEver ? ['new'] : []),
    ...(report.firstReportThisMonth ? ['firstThisMonth'] : []),
    `version#${report.version}`,
    ...report.frameworks.map((value) => `framework#${value}`),
    ...report.bundlers.map((value) => `bundler#${value}`),
    ...report.agents.map((value) => `agent#${value}`),
    `os#${report.os}`,
    `node#${report.node}`,
    `activeDays#${report.activeDays}`,
    `annotationsCreated#${report.annotationsCreated}`,
    `annotationsResolved#${report.annotationsResolved}`,
  ];
}

function toPeriodTotals(item: Record<string, AttributeValue>): PeriodTotals {
  const counts = Object.entries(item)
    .filter(([name]) => name !== 'pk' && name !== 'sk')
    .map(([name, value]) => [name, Number(value.N)]);
  return { period: item.sk.S ?? '', counts: Object.fromEntries(counts) };
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof TransactionCanceledException &&
    (error.CancellationReasons ?? []).some(
      (reason) => reason.Code === 'TransactionConflict',
    )
  );
}
