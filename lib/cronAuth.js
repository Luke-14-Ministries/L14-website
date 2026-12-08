// The daily jobs' shared check (security review, 8 Dec 2026): Vercel sends
// "Authorization: Bearer <CRON_SECRET>". Compared in constant time, so the
// answer's timing says nothing about how much of a guess was right; both
// sides are hashed first, because timingSafeEqual needs equal lengths.
// Refuses when CRON_SECRET is not set at all.
import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(String(s)).digest();

export function cronAuthorized(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = request.headers.get('authorization') ?? '';
  return timingSafeEqual(digest(got), digest(`Bearer ${secret}`));
}
