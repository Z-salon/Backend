import { DateTime } from 'luxon';

/**
 * Format an appointment instant in the branch timezone for user messages.
 * Timestamps are stored as UTC instants; user-facing text uses branch local time.
 */
export function formatAppointmentDateTime(scheduledStart: Date, timezone: string): string {
  const dt = DateTime.fromJSDate(scheduledStart).setZone(timezone);
  if (!dt.isValid) {
    return DateTime.fromJSDate(scheduledStart).toUTC().toFormat("ccc, dd LLL yyyy 'at' HH:mm 'UTC'");
  }
  return dt.toFormat("ccc, dd LLL yyyy 'at' hh:mm a");
}

/**
 * Generate the public customer-facing confirmation URL.
 * The frontend uses this token when calling public appointment-confirmation APIs.
 */
export function buildConfirmationUrl(frontendBaseUrl: string, token: string): string {
  return `${frontendBaseUrl.replace(/\/$/, '')}/appointments/confirm/${token}`;
}
