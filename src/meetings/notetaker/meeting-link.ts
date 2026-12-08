// Finds the video call a calendar event points at. Only Google Meet, Zoom and Teams links are
// accepted, because those are the calls Nylas Notetaker can join. The invitation is written by
// whoever organised the meeting, so anything that is not one of those hosts is ignored.

const PATTERNS: readonly RegExp[] = [
  /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:\?[^\s"'<>]*)?/i,
  /https:\/\/(?:[a-z0-9-]+\.)?zoom\.us\/(?:j|my|w)\/[^\s"'<>]+/i,
  /https:\/\/teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet)\/[^\s"'<>]+/i,
];

function firstLink(text: string): string | null {
  const decoded = text.replaceAll('&amp;', '&');
  for (const pattern of PATTERNS) {
    const match = pattern.exec(decoded);
    if (match) return match[0].replace(/[).,;]+$/, '');
  }
  return null;
}

export function findMeetingLink(event: {
  conferencing: Record<string, unknown> | null;
  location: string;
  description: string;
}): string | null {
  const details = event.conferencing?.['details'];
  const url = typeof details === 'object' && details !== null ? (details as Record<string, unknown>)['url'] : undefined;
  for (const text of [typeof url === 'string' ? url : '', event.location, event.description]) {
    const link = firstLink(text);
    if (link) return link;
  }
  return null;
}
