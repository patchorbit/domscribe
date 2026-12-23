/**
 * Domscribe CLI
 *
 * Commands:
 *   serve   - Start the relay server (foreground or daemon)
 *   stop    - Stop a running daemon
 *   status  - Check relay status
 *   mcp     - Start MCP adapter for agent integration
 *   telemetry - Show or change anonymous usage telemetry
 */
import { Command } from 'commander';
import {
  stopSendingIfEnvironmentOff,
  type TelemetryContext,
} from '../telemetry/index.js';
import { RELAY_VERSION } from '../version.js';
import { InitCommand } from './commands/init.command.js';
import { ServeCommand } from './commands/serve.command.js';
import { StopCommand } from './commands/stop.command.js';
import { StatusCommand } from './commands/status.command.js';
import { IssueCommand } from './commands/issue.command.js';
import { McpCommand } from './commands/mcp.command.js';
import { createTelemetryCommand } from './commands/telemetry.command.js';

/**
 * Build the CLI.
 *
 * @param makeTelemetryContext - Lets tests keep telemetry state out of the
 * user's home directory.
 */
export function createProgram(
  makeTelemetryContext?: () => TelemetryContext,
): Command {
  const program = new Command('domscribe')
    .description(
      'Domscribe Relay - Local development server for UI-aware dev tooling',
    )
    .version(RELAY_VERSION)
    // Runs before every command. A relay that is already running may have
    // started without the off switch that this process sees.
    .hook('preAction', () =>
      stopSendingIfEnvironmentOff(makeTelemetryContext?.()),
    );

  const commands = [
    ServeCommand,
    StopCommand,
    StatusCommand,
    McpCommand,
    InitCommand,
    createTelemetryCommand(makeTelemetryContext),
    IssueCommand,
  ];
  for (const command of commands) program.addCommand(command);
  return program;
}

export const program = createProgram();
