// Validates and stores a batch of trace events for one experiment.
// Event shape: { type, body }. Types: trace-create, trace-update, observation-create,
// observation-update, score-create, experiment-finish. IDs are created by the client.
import * as repo from './db.js';
import { FAILURE_CATEGORIES } from '../client/src/sandbox/evaluators.js';

export const MAX_EVENTS = 100;
export const MAX_TEXT_BYTES = 20 * 1024;
export const TRUNCATION_MARKER = '…[truncated]';

const STATUSES = ['running', 'ok', 'error'];
const OBS_TYPES = ['generation', 'tool', 'evaluator'];

// Field checkers. Text fields (input/output/metadata) have no length check here
// because capText cuts them; express.json's body limit bounds the request itself.
const id = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const label = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;
const text = (v) => typeof v === 'string';
const time = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const count = (v) => Number.isInteger(v) && v >= 0;
const oneOf = (list) => (v) => list.includes(v);
const positiveInt = (v) => Number.isInteger(v) && v > 0;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

const SPECS = {
  'trace-create': {
    required: { id, name: label, started_at: time },
    optional: { input: text, metadata: text, dataset_item_id: positiveInt },
  },
  'trace-update': {
    required: { id },
    optional: { output: text, status: oneOf(STATUSES), ended_at: time },
  },
  'observation-create': {
    required: { id, trace_id: id, type: oneOf(OBS_TYPES), name: label, started_at: time },
    optional: { parent_id: id, input: text, model: label },
  },
  'score-create': {
    required: { id, trace_id: id, name: label, value: finite, source: oneOf(['code']) },
    optional: { observation_id: id, category: oneOf(FAILURE_CATEGORIES), comment: text },
  },
  'experiment-finish': {
    required: { status: oneOf(['finished', 'stopped']), finished_at: time },
    optional: {},
  },
  'observation-update': {
    required: { id },
    optional: {
      output: text, status: oneOf(STATUSES), ended_at: time,
      tokens_in: count, tokens_out: count, latency_ms: count,
      input: text, model: label, // known only after the call, e.g. the prompt the server built
    },
  },
};

// Returns an error message, or null if the event is well formed.
export function validateEvent(event) {
  if (!event || typeof event !== 'object') return 'event must be an object';
  const spec = SPECS[event.type];
  if (!spec) return `unknown event type: ${String(event.type)}`;
  const body = event.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  for (const [key, ok] of Object.entries(spec.required)) {
    if (!ok(body[key])) return `missing or invalid ${key}`;
  }
  for (const [key, ok] of Object.entries(spec.optional)) {
    if (body[key] != null && !ok(body[key])) return `invalid ${key}`;
  }
  for (const key of Object.keys(body)) {
    if (!(key in spec.required) && !(key in spec.optional)) return `unknown field ${key}`;
  }
  return null;
}

// Cuts text to MAX_TEXT_BYTES (UTF-8) and reports whether it was cut.
export function capText(value) {
  if (value == null) return { text: null, truncated: false };
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= MAX_TEXT_BYTES) return { text: value, truncated: false };
  return { text: bytes.subarray(0, MAX_TEXT_BYTES).toString('utf8') + TRUNCATION_MARKER, truncated: true };
}

const iso = (v) => (v == null ? null : new Date(v).toISOString());

// Stores one valid event. Returns an error message, or null on success.
// Every check makes sure the event only touches data of `experimentId`.
function applyEvent(db, experimentId, { type, body }) {
  switch (type) {
    case 'score-create': {
      if (repo.getTraceExperiment(db, body.trace_id) !== experimentId) return 'trace not found in this experiment';
      const existing = repo.getScoreOwner(db, body.id);
      if (existing) return existing.trace_id === body.trace_id ? null : 'score id is already used';
      if (body.observation_id != null && repo.getObservationOwner(db, body.observation_id)?.trace_id !== body.trace_id) {
        return 'observation not found in this trace';
      }
      const comment = capText(body.comment);
      repo.insertScore(db, {
        id: body.id, trace_id: body.trace_id, observation_id: body.observation_id ?? null,
        name: body.name, value: body.value, category: body.category ?? null,
        source: body.source, comment: comment.text,
      });
      return null;
    }
    case 'experiment-finish': {
      repo.finishExperiment(db, { id: experimentId, status: body.status, finished_at: iso(body.finished_at) });
      return null;
    }
    case 'trace-create': {
      const owner = repo.getTraceExperiment(db, body.id);
      if (owner !== undefined) return owner === experimentId ? null : 'trace id is already used';
      if (body.dataset_item_id != null) {
        const item = repo.getDatasetItem(db, body.dataset_item_id);
        if (!item || item.dataset_id !== repo.getExperimentRow(db, experimentId)?.dataset_id) {
          return "dataset item is not in this experiment's dataset";
        }
      }
      const input = capText(body.input);
      const metadata = capText(body.metadata);
      repo.insertTrace(db, {
        id: body.id, experiment_id: experimentId, dataset_item_id: body.dataset_item_id ?? null, name: body.name,
        input: input.text, metadata_json: metadata.text, started_at: iso(body.started_at),
        truncated: Number(input.truncated || metadata.truncated),
      });
      return null;
    }
    case 'trace-update': {
      if (repo.getTraceExperiment(db, body.id) !== experimentId) return 'trace not found in this experiment';
      const output = capText(body.output);
      repo.updateTrace(db, {
        id: body.id, output: output.text, status: body.status ?? null,
        ended_at: iso(body.ended_at), truncated: Number(output.truncated),
      });
      return null;
    }
    case 'observation-create': {
      if (repo.getTraceExperiment(db, body.trace_id) !== experimentId) return 'trace not found in this experiment';
      const existing = repo.getObservationOwner(db, body.id);
      if (existing) return existing.trace_id === body.trace_id ? null : 'observation id is already used';
      // The parent must already exist in the same trace. The client sends events in order,
      // so this holds in normal use, and it makes parent cycles impossible.
      if (body.parent_id != null && repo.getObservationOwner(db, body.parent_id)?.trace_id !== body.trace_id) {
        return 'parent observation not found in this trace';
      }
      const input = capText(body.input);
      repo.insertObservation(db, {
        id: body.id, trace_id: body.trace_id, parent_id: body.parent_id ?? null,
        type: body.type, name: body.name, input: input.text, model: body.model ?? null,
        started_at: iso(body.started_at), truncated: Number(input.truncated),
      });
      return null;
    }
    case 'observation-update': {
      if (repo.getObservationOwner(db, body.id)?.experiment_id !== experimentId) {
        return 'observation not found in this experiment';
      }
      const output = capText(body.output);
      const input = capText(body.input);
      repo.updateObservation(db, {
        id: body.id, output: output.text, input: input.text, model: body.model ?? null, status: body.status ?? null,
        tokens_in: body.tokens_in ?? null, tokens_out: body.tokens_out ?? null,
        latency_ms: body.latency_ms ?? null, ended_at: iso(body.ended_at),
        truncated: Number(output.truncated || input.truncated),
      });
      return null;
    }
  }
}

// Stores a batch in one transaction, in order. A bad event is reported by its index
// and skipped; it does not cancel the rest of the batch.
export function ingestBatch(db, experimentId, events) {
  const errors = [];
  db.transaction(() => {
    events.forEach((event, index) => {
      let error = validateEvent(event);
      if (!error) {
        try {
          error = applyEvent(db, experimentId, event);
        } catch (err) {
          console.error(`ingest: could not store event ${index}: ${err.message}`);
          error = 'could not store event';
        }
      }
      if (error) errors.push({ index, error });
    });
  })();
  return { accepted: events.length - errors.length, errors };
}
