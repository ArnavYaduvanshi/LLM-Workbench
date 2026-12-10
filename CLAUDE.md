# LLM Workbench

A small, Langfuse-inspired platform for tracing and evaluating LLM apps and agents. It records runs as trace trees, ingests events in batches, runs experiments over a dataset of validated tasks, scores them with code evaluators, and compares experiments side by side.

The full design is in `design.md` (an editable copy of the original `LLM_Workbench_Design_Document.pdf`; section 12 records decisions and known limitations made since). Treat it as the source of truth for scope, architecture, data model, API and eval method. If the code and the document disagree, stop and ask which one is right.

## How to work with me

- Build one step at a time, in the order of the "Build steps" table in the design document.
- Before each step, tell me your plan in a few lines and wait for my go-ahead. Do not write code before I approve the plan.
- Implement only what that step needs. Do not add features, abstractions or dependencies I did not ask for.
- Stop when the step's "done when" check passes. Show me how to verify it, then wait.
- Do not start Tier 2 until Tier 1 is deployed and working. Do not touch Tier 3.
- When a design decision is open, give me two or three options with tradeoffs and let me choose. Do not decide for me.
- If my plan has a flaw or could break something, say so plainly before building it.
- Explain non-obvious code when I ask. Keep files small and readable, since I need to explain and change this code myself.
- When you fix a bug, tell me the cause, not just the fix, and add a test that would have caught it.

## Stack

- Frontend: React (Vite) single-page app
- Backend: Node.js with Express, which also serves the built React files (one deployable service)
- Database: SQLite via better-sqlite3
- Model provider: one stable Flash-class model through the Gemini API, called only from the server (`GEMINI_MODEL`, currently `gemini-3.5-flash-lite`; experiments from steps 5 and 6 used `gemini-3.8-flash`), called with plain `fetch` (no SDK)
- Hosting: Render free web service (`render.yaml`). Vercel was rejected: serverless instances cannot share or keep a SQLite file. Postgres may replace SQLite later; keeping all SQL in `server/db.js` keeps that switch contained.
- Node 22.x, pinned in `engines`. better-sqlite3 is pinned to 12.x: 13.2.0 segfaulted on Windows/Node 22 on the first `new Database()`.
- One root `package.json` with `server/` and `client/` folders.

## Architecture rules

- The runner is a client of the platform. It never writes to the database directly. It emits traces through the tracing client and `/api/ingest`.
- The tracing client queues events in memory, flushes in batches (by timer or size), retries with backoff, caps the queue, and never throws into the caller.
- Generated code runs only in a browser Web Worker with `fetch`, `XMLHttpRequest`, `WebSocket` and `importScripts` removed and a hard timeout enforced with `terminate()`.
- All SQL lives in one data-access module. Routes call it and contain no SQL.
- A dataset item is accepted only if its starter code fails its tests and its reference solution passes them.
- Setups (`single_shot`, `retry_loop`, `tool_agent`) share one run interface. The item lifecycle (open trace, attempt, grade, score, close) is one shared skeleton.
- Use a design pattern only where it makes the code simpler.

## Schema decisions (differ from or extend the PDF; refer to these when changing the schema)

The schema lives in `server/db.js`. These choices are not yet in the PDF:

- `observations` has `started_at` and `ended_at` (ISO strings) in addition to `latency_ms`. The tree orders siblings by `started_at`.
- `traces` and `observations` have a `truncated` flag (0/1). Text fields over 20 KB (UTF-8) are cut, end with `…[truncated]`, and set the flag; the trace viewer shows a badge.
- `observations.parent_id` must point to an observation that already exists in the same trace (checked at ingest), which makes cycles impossible.
- `experiments.dataset_id` and `setup_id` have no foreign keys until the datasets and setups tables exist.
- `daily_counters(day, name, count)` backs the daily-cap middleware (`server/middleware/dailyCap.js`). Days are UTC.
- `datasets` and `dataset_items` follow the design columns. Item ids are integers that are fixed in `datasets/v1.json`. `reference_solution` holds a file map for code items, or the answer text for extraction. For extraction, `starter_files["answer.json"]` is a plausible wrong answer that the checker must reject, and `tests` holds one rule `{ field, match }` per expected key. Strings are compared in Unicode NFC form (accents stay required). A `text` rule compares strings ignoring case, surrounding whitespace and repeated whitespace. An `exact` rule must match exactly; use it for dates, times and other formats the prompt states, and for numbers. If the whole answer is one Markdown code fence, the fence is removed before JSON parsing; prose around the JSON is still `bad_format`.
- `prompts` and `setups` follow the design columns and come from `seed/setups.json` (imported by `server/setups.js`, which upserts by id on every start). A prompt template holds the task framing only. Prompt v2 ("self-check") is v1 plus one sentence and is used by setup A2. Never edit a prompt or repoint a setup once it has run: add a new prompt id and setup id instead, because an experiment's prompt is read through its setup. `GET /api/prompts` lists the versions.
- `scores` has an extra `category` column (one of the failure categories, or NULL on a pass). The runner records one `pass` score (value 1 or 0, `source = "code"`) per item run, linked to its evaluator observation. The experiment seed export and import carry `category`.
- The dataset import (`server/datasets.js`) upserts by id on every start, so the committed file is the source of truth. It never runs code. `npm test` validates every item (the starter must fail, the reference must pass).

## Ingest protocol

- `POST /api/experiments` (capped by `EXPERIMENTS_DAILY_CAP` per UTC day, default 20) returns `{ id, token, expires_at }`.
- The token is `base64url(payload).HMAC-SHA256(payload, INGEST_SECRET)`, where the payload is `{ exp_id, expires_at }`. It lasts 90 minutes.
- `POST /api/ingest` takes `Authorization: Bearer <token>` and `{ events: [{ type, body }] }`, with at most 100 events. The types are `trace-create`, `trace-update`, `observation-create` and `observation-update`. The client creates the IDs.
- Ingest is idempotent by ID: inserts ignore existing IDs, and updates change only the fields sent. Every event may touch only the token's experiment. Bad events come back as `errors: [{ index, error }]` and do not cancel the batch.
- The tracing client is `client/src/tracing/client.js`. `observe(opts, fn)` is the design's `trace(name, fn)` decorator; it is named `observe` because it records an observation, not a trace.

## Running locally

- `npm run dev` restarts the server when its code changes; use it while developing.
- `npm start` loads server code once at startup but serves `dist/` from disk on every request. After pulling or changing server code, restart it, or a newer page will call routes the old server does not have (unknown `/api` routes answer 404 "no API route for …").

## Model calls and runs

- `POST /api/llm` needs the experiment's ingest token and takes only `{ item_id, followups }`. The server builds the system prompt (the setup's prompt template plus `formatInstructions(type)`) and the first user message (`renderTask(item)`). Both functions live in `client/src/runner/answerFormat.js`, next to the parser. `followups` alternate assistant and user, end with a user turn, and are capped at 6 messages of 20 KB each (a follow-up can be the model's previous answer).
- `/api/health` returns `{ ok, model }`: the model new runs use (`GEMINI_MODEL`, the name only), or null when there is no key. The home page badge (`modelBadge()` in `format.js`) shows it and says whether the listed results came from the same model.
- `buildSystemPrompt(template, type)` in `answerFormat.js` is the one place the system prompt is put together: `/api/llm` sends it and the experiment and compare pages show it (a test checks they match for every setup and task type).
- The answer format for code items is a `File: <path>` line followed by the whole file in a fenced block. The parser tolerates Markdown around the header and any fence label. Extraction answers are plain JSON (a fence around the whole answer is allowed).
- `DAILY_CAP` (default 20) counts every call to the provider, retries included. The Gemini adapter allows 180 s per attempt and makes up to 3 attempts. It retries 5xx and network errors, and retries a 429 only when the provider asks for a wait of 30 s or less. It never retries a timeout: the model can think for minutes, and a retry repeats the slow call and uses quota.
- `/api/llm` returns `attempts` (one entry per provider call: outcome, `at_ms`, `ms`), also on errors. When there was more than one attempt, the runner records each one as a child observation of the generation. The children carry no tokens, and they are not counted as model turns. The generation's `latency_ms` is the successful attempt's time.
- The current key and model allow 500 calls a day (`DAILY_CAP=500` in `.env` and `render.yaml`; the code default stays 20). The runner still waits 13 s between calls, which is safe for 5 calls a minute. Rate-limit waits happen before a trace opens or between turns, never inside an observation, so they never count as latency.
- The experiment table splits each run's time into model time (the attempts' `latency_ms`), test time (the evaluators'), wait time (trace time not covered by any attempt or test run, i.e. the rate-limit wait) and total. `getExperimentTraces` in `server/db.js` computes them.
- Trace shape: each model turn is a generation named `attempt N` under the trace, and its evaluator is nested under that generation. The score links to the evaluator of the last attempt.
- Setup B (`setups/retryLoop.js`) retries after any failure except `api_error`, up to `config.max_attempts` (1 to 4, seed value 3). The feedback (`runner/feedback.js`) lists failing tests with their messages for code items, only the wrong field names for extraction (never expected values), and the format rules again for `bad_format`; it is capped at 4000 characters.
- The runner (`client/src/runner/`) lives in the browser. `runItem` is the shared lifecycle; setups are strategies in `runExperiment.js` `STRATEGIES`. A failed model call is scored `api_error`. The daily cap, and a server without a model key (`/api/llm` 503 with kind `not_configured`), stop the run at once (the experiment status becomes `stopped`). A rate-limit error ends that item run as `api_error`; the runner then waits `RATE_LIMIT_WAIT_MS` (60 s) between traces and runs the same item and repeat again as a new trace, up to `RATE_LIMIT_RETRIES` (3) times, before it stops the run. `runExperiment` takes an injectable `sleep` for tests.
- `/run` shows an expected time before a run (`client/src/runner/runTime.js`: about the call interval plus 1 to 5 s per call; for B the high end assumes every item uses all attempts) and the time left during it. `explainStop()` turns a stop into plain words: which limit was hit, that finished runs are saved, and when the limit resets.
- UI: a nav bar on every page (Experiments, Run, Compare, Limitations & future, Sandbox checks). The home page shows the key comparisons from `client/src/keyResults.js`, picked by setup id (1 against 2, 1 against 3), not by experiment id. `/about` is a short version of `future.md`; keep the two in step.

## Sandbox

- `client/src/sandbox/harness.js` is shared by the browser Worker and the Node test runner. It has no imports, and every export is a declaration that starts with `export `.
- `/sandbox-worker.js` is built by the server from `harness.js` (with `export ` removed) plus `worker-main.js`, wrapped in one function so that no harness name is a global. It is served with the CSP `default-src 'none'; script-src 'unsafe-eval'`.
- Inside the Worker, `lockdown` removes the network APIs, nested workers and `postMessage` from the global object and its prototype chain. The Worker refuses to run if any of them is still reachable.
- A fresh Worker is used for every run, with a 2 s hard limit through `terminate()`.
- `test/support/nodeSandbox.js` runs only our own task files, never model output.
- Failure categories: a parse error is `syntax_error`, an `AssertionError` from our `assert` is `wrong_output`, any other throw is `runtime_error`, a killed run is `timeout`, and unparseable extraction output is `bad_format`.
- The real browser checks (blocking and timeout) run on `/sandbox`.

## Security rules

- Never commit secrets. `.gitignore` (including `.env`) comes before the first commit, and `.env.example` leaves `GEMINI_API_KEY` and `INGEST_SECRET` empty (a test enforces it), so an unedited copy cannot start with a secret published in the repo.
- Secrets live in environment variables: `GEMINI_API_KEY`, `DAILY_CAP`, `INGEST_SECRET`. Non-secret config: `GEMINI_MODEL`, `EXPERIMENTS_DAILY_CAP`, `DB_PATH`.
- `/api/llm` accepts only known dataset items, caps message count and size, adds the system prompt on the server, and enforces the daily call limit.
- `/api/ingest` accepts only traces tied to an experiment the server created, through a short-lived token, and caps batch size and text length.
- Cap the stored text size per observation.
- Never log or print API keys.

## Data and evals

- Datasets, setups, prompt versions and saved experiments with their traces are committed as a seed JSON and imported on startup when the database is empty. The import must be idempotent.
- Saved experiments live in `seed/experiments.json`, written by `npm run export-seed -- --db <path> <ids>` (`server/seed.js`). The server imports it only when the experiments table is empty; rows keep their ids and existing ids are skipped. The seeded runs were made in `data/seed-run.db` (gitignored).
- Every rule an item's tests depend on must be stated in its prompt. For bug-fixing items, each planted bug must be caught by a test on its own.
- `datasets/v1.json` has 12 items, 4 per type (ids 2, 3, 5 and 9 were replaced in place before release 1.0.0; from now on, a changed item gets a new id). Code items have named tests plus one table test of extra cases worked out from the reference. `test/mutants.test.js` lists plausible wrong solutions per code item (find/replace on the reference, or one buggy starter file put back); each must fail and must parse. Add mutants when adding a code item.
- Runs scored `api_error` are provider failures, not model results: report them separately and leave them out of pass rates, averages, by-type numbers and comparisons. Model time counts only successful calls (generations with status `ok`).
- Runner tests start the server with `seedItems: [1, 2, 3]`, so their scripted answers do not change when the dataset grows. The scripted answers use the content of items 1 to 3, so update them if those items change. Timing tests use a fake clock: `createPacer(ms, { now, sleep })` and `createTracer({ now })`.
- Failure categories: `syntax_error`, `runtime_error`, `wrong_output`, `timeout`, `bad_format`, `step_limit`, `api_error`.
- Report pass rate with a Wilson interval. `wilson()` and `passRate()` live in `client/src/format.js`: every pass rate shows a 95% interval over runs, and the tooltips state that repeats make the true range wider. Setup C (tool agent) is set aside for now; v1 is complete (step 10 done: README, MIT license, version 1.0.0). No git tag was made, by choice. Compare experiments item by item with a regression diff and a paired test (McNemar). Describe results in plain words and state limits.
- The comparison (`server/compare.js`, `GET /api/compare?a=ID&b=ID`, page `/compare?a=1&b=2`) needs both experiments on the same dataset; setups and models may differ. Each item's result is its pass fraction over counted runs (`api_error` runs are not counted): higher in B is fixed, lower is broken, equal is same, and an item with no counted run on one side is "no data". The paired test is an exact two-sided sign test on fixed vs broken items (McNemar on items). `describe()` writes the result and its limits in plain words.

## Conventions

- Validate all request bodies on the server. Return clear error messages and correct status codes.
- Add a test for each piece of logic that can silently go wrong (the sandbox, the checker, the retry loop, the batching client).
- Keep commits small, one logical change each, with a clear message.
- Update this file and the design document when a decision changes.
