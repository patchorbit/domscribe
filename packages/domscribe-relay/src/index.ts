/**
 * @domscribe/relay - Local development relay server for Domscribe
 * @module @domscribe/relay
 */
// Relay Lifecycle exports
export { RelayControl } from './lifecycle/relay-control.js';

// Telemetry exports for the framework and bundler integrations
export {
  showTelemetryNotice,
  stopSendingIfEnvironmentOff,
} from './telemetry/index.js';
