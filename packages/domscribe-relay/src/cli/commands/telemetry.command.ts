/**
 * `domscribe telemetry` - see and control anonymous usage telemetry.
 *
 * These commands are run by the user, so they may print. Background telemetry
 * code never does.
 * @module @domscribe/relay/cli/commands/telemetry
 */
import { Command } from 'commander';

import {
  buildEmptyReport,
  buildReport,
  getSendOutlook,
  getTelemetryStatus,
  setTelemetryEnabled,
  type NotDue,
  type OffReason,
  type TelemetryContext,
} from '../../telemetry/index.js';
import { getWorkspaceRoot } from '../utils.js';

const OFF_REASONS: Record<OffReason, string> = {
  env: 'DOMSCRIBE_TELEMETRY is set',
  'do-not-track': 'DO_NOT_TRACK is set',
  ci: 'running in CI',
  project: 'turned off in domscribe.config.json',
  user: 'turned off on this machine',
  unreadable: 'settings could not be read',
};

/** The project's setting only counts if a workspace is found. */
function defaultContext(): TelemetryContext {
  let workspaceRoot: string;
  try {
    workspaceRoot = getWorkspaceRoot() ?? process.cwd();
  } catch {
    // An invalid config file must not stop these commands.
    workspaceRoot = process.cwd();
  }
  return { workspaceRoot };
}

function write(command: Command, stream: 'out' | 'err', text: string): void {
  const output = command.configureOutput();
  (stream === 'out' ? output.writeOut : output.writeErr)?.(`${text}\n`);
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function describeNotDue(notDue: NotDue): string {
  switch (notDue.reason) {
    case 'blocked':
      return notDue.until
        ? `Nothing will be sent until ${day(notDue.until)} (UTC), because an environment off switch was seen recently.`
        : 'Nothing will be sent, because an environment off switch was seen recently.';
    case 'notice-not-shown':
      return 'Nothing will be sent yet: the notice has not been shown.';
    case 'notice-period':
      return `Nothing will be sent before ${day(notDue.until)} (UTC), 7 days after the notice was shown.`;
    case 'already-reported':
      return 'Nothing more will be sent: a report was already sent this week.';
    case 'no-usage':
      return 'Nothing will be sent yet: there is no usage to report.';
  }
}

function describeOutlook(ctx: TelemetryContext): string {
  const outlook = getSendOutlook(ctx);
  switch (outlook.sends) {
    case 'off':
      return `Nothing will be sent: telemetry is off (${OFF_REASONS[outlook.reason]}).`;
    case 'due':
      return 'This report would be sent the next time a relay runs, at most once a week.';
    case 'later':
      return describeNotDue(outlook);
  }
}

/** New instances let tests inject the context, with no user-facing flags. */
export function createTelemetryCommand(
  makeContext: () => TelemetryContext = defaultContext,
): Command {
  const telemetry = new Command('telemetry').description(
    'Show or change anonymous usage telemetry settings',
  );

  telemetry.addCommand(
    new Command('status')
      .description('Show whether telemetry is on, and why not if it is off')
      .action((_options: unknown, command: Command) => {
        const status = getTelemetryStatus(makeContext());
        write(
          command,
          'out',
          status.on
            ? 'Telemetry is on.'
            : `Telemetry is off: ${OFF_REASONS[status.reason]}.`,
        );
      }),
  );

  telemetry.addCommand(
    new Command('show')
      .description('Print the report that would be sent, as JSON')
      .action((_options: unknown, command: Command) => {
        const ctx = makeContext();
        let report = buildReport(ctx);
        if (!report) {
          report = buildEmptyReport(ctx);
          write(
            command,
            'err',
            'Settings could not be read, so this report has no usage and nothing will be sent.',
          );
        }
        write(command, 'out', JSON.stringify(report, null, 2));
        write(command, 'err', describeOutlook(ctx));
      }),
  );

  telemetry.addCommand(
    new Command('off')
      .description('Turn telemetry off on this machine and delete unsent data')
      .action((_options: unknown, command: Command) => {
        if (!setTelemetryEnabled(false, makeContext())) {
          command.error(
            'Could not save the setting. Set DOMSCRIBE_TELEMETRY=0 to turn telemetry off instead.',
            { exitCode: 1, code: 'domscribe.telemetry' },
          );
        }
        write(
          command,
          'out',
          'Telemetry is off on this machine. Unsent data was deleted.',
        );
      }),
  );

  telemetry.addCommand(
    new Command('on')
      .description('Undo `telemetry off` on this machine')
      .action((_options: unknown, command: Command) => {
        const ctx = makeContext();
        if (!setTelemetryEnabled(true, ctx)) {
          command.error(
            'Could not save the setting. Run `domscribe telemetry off`, then `domscribe telemetry on`.',
            { exitCode: 1, code: 'domscribe.telemetry' },
          );
        }
        const status = getTelemetryStatus(ctx);
        write(
          command,
          'out',
          status.on
            ? 'Telemetry is on.'
            : `Telemetry is still off: ${OFF_REASONS[status.reason]}.`,
        );
      }),
  );

  return telemetry;
}

export const TelemetryCommand = createTelemetryCommand();
