// Middleware: require "Authorization: Bearer <ingest token>" for a live experiment.
// On success sets req.experimentId, the only experiment this request may write to.
import { verifyIngestToken } from '../tokens.js';
import { experimentExists } from '../db.js';

export function requireIngestToken({ db, secret, now = () => Date.now() }) {
  return (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const result = verifyIngestToken(token, secret, now());
    if (!result.ok) return res.status(401).json({ error: result.error });

    // A valid token can outlive its experiment (e.g. the free host wiped the disk).
    if (!experimentExists(db, result.experimentId)) {
      return res.status(401).json({ error: 'experiment for this token no longer exists' });
    }
    req.experimentId = result.experimentId;
    next();
  };
}
