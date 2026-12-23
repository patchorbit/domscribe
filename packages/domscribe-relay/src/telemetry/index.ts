/**
 * Anonymous usage telemetry.
 * @module @domscribe/relay/telemetry
 */
export { detectAgent, detectFramework } from './detect.js';
export {
  getOverlayNotice,
  NOTICE_TEXT,
  recordOverlayNoticeShown,
  showTelemetryNotice,
} from './notice.js';
export type { OverlayNotice } from './notice.js';
export { scheduleReports } from './schedule.js';
export { getTelemetryStatus, TELEMETRY_OFF_VARIABLES } from './settings.js';
export type { OffReason, TelemetryContext } from './settings.js';
export { TelemetryStore } from './store.js';
export type { TelemetryState } from './store.js';
export {
  buildEmptyReport,
  buildReport,
  getSendOutlook,
  previewReport,
  NOTICE_VERSION,
  recordUsage,
  sendReportIfDue,
  setTelemetryEnabled,
  stopSendingIfEnvironmentOff,
} from './telemetry.js';
export type { NotDue, SendOutlook, UsageEvent } from './telemetry.js';
