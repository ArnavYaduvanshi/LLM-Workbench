// Middleware: allow at most `limit` calls per UTC day for the counter `name`.
// The count lives in SQLite, so it is shared by all requests. Note: on Render's free
// plan the disk is wiped on restart, which also resets the count (documented limit).
import { incrementDailyCounter } from '../db.js';

export function dailyCap({ db, name, limit, now = () => Date.now() }) {
  return (req, res, next) => {
    const day = new Date(now()).toISOString().slice(0, 10); // e.g. "2026-12-09" in UTC
    if (!incrementDailyCounter(db, name, day, limit)) {
      return res
        .status(429)
        .json({ error: `daily ${name} limit reached (${limit} per day); it resets at 00:00 UTC` });
    }
    next();
  };
}
