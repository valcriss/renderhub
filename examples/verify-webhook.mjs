// How an application checks a RenderHub webhook. No dependency beyond Node.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const REPLAY_WINDOW_SECONDS = 300;

/**
 * `rawBody` is the exact text received, before any JSON parsing. `seen` remembers
 * event ids (in a database for a real service): delivery is at least once.
 * Returns the event, 'duplicate', or null when the request must be refused.
 */
export function verifyWebhook(secret, headers, rawBody, seen, now = Math.floor(Date.now() / 1000)) {
  const timestamp = Number(headers['rh-timestamp']);
  if (!Number.isInteger(timestamp) || Math.abs(now - timestamp) > REPLAY_WINDOW_SECONDS) return null;
  const expected = Buffer.from(`v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`);
  const given = Buffer.from(String(headers['rh-signature'] ?? ''));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const event = JSON.parse(rawBody);
  // The signature covers the body, not this header: trust the body.
  if (event.eventId !== headers['rh-event-id']) return null;
  if (seen.has(event.eventId)) return 'duplicate';
  seen.add(event.eventId);
  return event;
}
