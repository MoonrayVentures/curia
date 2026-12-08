// The line put in front of an emailed meeting invitation while meeting notes are on (ADR-104).
// Joining is done by code from the calendar, so the agent only needs to know not to refuse.

import { parseCalendarMethod } from '../../channels/email/auto-generated-mail.js';

export const MEETING_INVITATION_NOTE =
  '[This email is a meeting invitation. Meeting notes are automatic: if it has a Google Meet, Zoom or Teams link and ' +
  'the principal is on it, a notetaker joins at the start time and the principal is emailed the notes afterwards. ' +
  'You have nothing to schedule. Do not say you cannot attend or take notes.]\n\n';

/** True for an invitation or update. RSVP replies and cancellations are not invitations. */
export function hasMeetingInvitation(metadata: unknown): boolean {
  const attachments = (metadata as { attachments?: unknown } | undefined)?.attachments;
  if (!Array.isArray(attachments)) return false;
  return attachments.some((entry) => {
    const attachment = entry as { isCalendarInvite?: boolean; contentType?: string };
    if (!attachment.isCalendarInvite) return false;
    const method = parseCalendarMethod(attachment.contentType);
    return method === undefined || method === 'REQUEST';
  });
}
