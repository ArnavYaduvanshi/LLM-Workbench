# LLM Workbench: Design Document

Status: design draft, Langfuse-inspired scope. This Markdown file is the editable source of truth; it started as a copy of the original PDF and records later decisions (see section 12).

## 1. Problem description

Teams building LLM features usually judge a prompt or agent change by trying a few examples by hand. Output varies from run to run, nothing is recorded, and nobody can say whether version B is better than version A, or what it costs.

[Langfuse](https://langfuse.com/) is an open-source platform that closes this loop with tracing, datasets, experiments and scores. **LLM Workbench** is a miniature of that loop, kept small so that every part stays easy to understand:

1. Trace: record each step of an app or agent as a tree of observations (generation, tool call, evaluator).
2. Ingest: a small client sends those events in batches to an ingestion API, and the app never waits on it.
3. Evaluate: run a dataset of validated tasks under a setup (an experiment) and attach scores from code evaluators.
4. Compare: put two experiments side by side with pass rate, tokens, latency and a per-task regression diff.

**Why it matters.** A team shipping LLM agents depends on knowing whether a change to those agents improves reliability. This project is a small version of that loop. It is a learning miniature, not a replacement for Langfuse, and the README says so.

**Research question for v1.** Does an agent that sees its own test failures (setup B), or that can read, edit and test files with tools (setup C), solve more small bug-fixing tasks than a single-shot answer (setup A), and what does it cost in tokens, time and steps?

**Goals**

- G1: Record every model call and tool call as a trace tree.
- G2: Provide a tracing client with batching that never blocks the app, and use it from the runner itself.
- G3: Run experiments over a dataset of validated tasks and store code-graded scores.
- G4: Compare two experiments with intervals and a per-task regression diff.
- G5: Version prompts lightly and compare versions on pass rate, tokens and latency.
- G6: Be safe and usable when deployed publicly.

**Non-goals for v1:** accounts and login, multiple model providers, a server-side code sandbox, LLM-as-judge, annotation queues, a playground, alerts, cost billing, and the rate limiter service (v2 items).

## 2. Users and use cases

Primary user: a developer iterating on prompts or small agents.

- UC1: Open the dashboard and read seeded results without waiting.
- UC2: Open a failed task and read its trace tree: generations, tool calls and test results.
- UC3: Launch a small live comparison (capped).
- UC4 (stretch): Add a new task and checker from the UI.

## 3. Scope

| Tier 1: must ship                                                 | Tier 2: add if Tier 1 is live                                    | Tier 3: later                               |
|-------------------------------------------------------------------|------------------------------------------------------------------|---------------------------------------------|
| Trace and observation tables with a tree viewer                   | Tool-using agent (read_file, write_file, run_tests)              | Human thumbs on traces                      |
| Ingestion client with batching, used by the runner                |                                                                  | CI gate (GitHub Action)                     |
| Dataset of validated tasks, experiments, code-graded scores       | Seeded prompt versions compared on pass rate, tokens and latency | Prompt edit UI with labels                  |
| Setup A (single shot) and setup B (retry loop with test feedback) | Wilson intervals on the dashboard                                | LLM-as-judge evaluator                      |
| Experiment compare view, regression diff with a paired test       |                                                                  | Rate limiter as middleware, second provider |
| Seeded results, deploy, README with documented limits             |                                                                  |                                             |

Tag the v1 release commit and build later work on a separate branch.

## 4. Architecture

```text
React SPA (Vite)
  Runner (a client of the platform): runs experiments and the agent loop
  Worker sandbox: executes generated JS and tests
  Dashboard: experiments, compare view, trace tree viewer
        |  tracing client: queue, batch, flush
        v
Express API
  /api/ingest   batched trace events (validated, size-limited)
  /api/llm      model proxy (key stays here, daily cap, retries)
  query routes  experiments, traces, scores, compare
        |                          \
        v                           Model provider (one stable Flash-class model, free tier)
SQLite (better-sqlite3): traces, observations, scores, prompts,
  datasets, dataset_items, setups, experiments
```

Express also serves the built React files, so the whole thing deploys as one service.

**Why the runner is a client of the platform.** The runner does not write to the database. It emits traces through the same tracing client and ingestion API that any other app could use. That separates the platform (storage, queries, viewer) from the example app, and it is what stops the project from being a script wrapped around an API call.

**Tracing client.** Events (trace start, observation start and end, score) go into an in-memory queue. A timer or a size threshold (for example every 2 seconds or 20 events) flushes a batch to /api/ingest. A failed flush retries with backoff, the queue has a size cap, and the client never throws into the caller. A wrapper, `observe(opts, fn)`, records an observation around any function so instrumented code stays short. (It was called trace(name, fn) in the first draft; it was renamed because it records an observation, not a trace.)

**Why the browser orchestrates runs.** Generated code is untrusted, and a browser Worker is the safest place to run it without building a container sandbox. One executor serves both live runs and seeding. The cost: the tab must stay open during a run, and v1 tasks are JavaScript only. In v2, move execution server-side into an isolated container.

**Flow for one item under setup B (retry loop, Tier 1)**

1. The runner opens a trace for the item and records the dataset item, the setup and the prompt version.
2. The runner asks the API for a model turn. The API validates the request, adds the system prompt, calls the provider, and returns text plus token counts. The client records a generation observation.
3. The runner extracts the code and runs the item's tests in the Worker. The client records an evaluator observation with the test output.
4. If tests fail and attempts remain (maximum 3), the model's answer and feedback built from the failure are appended to the history and the loop returns to step 2. Each attempt is a generation named `attempt N` directly under the trace, with its evaluator nested under it, so a retry shows as a second attempt in the same trace.
5. The final test result becomes a score: pass or fail, plus a failure category.
6. The client flushes its queue and the trace closes.

**Setup A** is one generation with its evaluator nested under it, and one score. **Setup C (Tier 2, tool agent)** replaces steps 3 and 4 with a tool loop: the model requests read_file, write_file or run_tests, the runner executes them against an in-memory file map and the Worker, each call is a tool observation, and a step limit (default 6) ends the loop.

## 5. Data model

```text
traces(id, experiment_id, dataset_item_id, name, input, output,
       started_at, ended_at, status, metadata_json, truncated)
observations(id, trace_id, parent_id, type, name, input, output, model,
             tokens_in, tokens_out, latency_ms, status,
             started_at, ended_at, truncated)
             -- type: generation | tool | evaluator
             -- parent_id must already exist in the same trace (checked at ingest)
scores(id, trace_id, observation_id, name, value, category, source, comment)
             -- source: code | human | llm_judge
             -- category: failure category, NULL on a pass
prompts(id, name, version, template, label, created_at)
datasets(id, name)
dataset_items(id, dataset_id, type, input, expected_json, starter_files_json,
              tests_json, reference_solution)
setups(id, name, kind, prompt_id, config_json)
             -- kind: single_shot | retry_loop | tool_agent
experiments(id, dataset_id, setup_id, model, status, note, started_at, finished_at)
daily_counters(day, name, count)
             -- backs the daily-cap middleware; day is a UTC date
             -- dataset_items.type: code_writing | bug_fixing | extraction
             -- reference_solution: file map (code items) or answer text (extraction)
```

`truncated` (0/1) is set when a text field was longer than 20 KB (UTF-8) and was cut; the cut text ends with `…[truncated]` and the trace viewer shows a badge. `started_at` and `ended_at` on observations sit next to `latency_ms` so the tree can order siblings by time and keep the start time of an observation that failed partway.

Indexes: observations(trace_id), observations(parent_id), traces(experiment_id), scores(trace_id).

Failure categories (stored on the score): syntax_error, runtime_error, wrong_output, timeout, bad_format, step_limit, api_error.

Task validation: a dataset item is accepted only if its starter code fails its tests and its reference solution passes them.

## 6. API design

| Method and path                               | Purpose                                                                   |
|-----------------------------------------------|---------------------------------------------------------------------------|
| GET /api/health                               | Liveness check for the host                                               |
| POST /api/ingest                              | Batched trace events (validated, size-limited, needs an experiment token) |
| POST /api/llm                                 | Proxy one model turn (validated and capped)                               |
| GET /api/datasets and /api/datasets/:id       | Datasets and their validated items                                        |
| GET /api/prompts                              | Prompt versions                                                           |
| POST /api/experiments                         | Create an experiment and return its ingest token                          |
| GET /api/experiments and /api/experiments/:id | List experiments; one experiment with its traces and scores               |
| GET /api/traces/:id                           | One trace with its observation tree                                       |
| GET /api/compare?a=ID&b=ID                    | Two experiments side by side: pass rate, tokens, latency, regression diff |

**The proxy and the ingest endpoint are not open relays.** The proxy accepts only known dataset items, caps message count and size, adds the system prompt server-side, and stops at a daily call limit. Ingest accepts only traces tied to an experiment the server created, through a short-lived token, and caps batch size and text length. Without this, visitors could use your free quota as their personal chatbot or fill your database.

**Ingest protocol (as built).**

- `POST /api/experiments` takes `{ note?, model? }`, is limited to `EXPERIMENTS_DAILY_CAP` per UTC day (default 20) by the daily-cap middleware, and returns `{ id, token, expires_at }`.
- The token is `base64url(payload).HMAC-SHA256(payload, INGEST_SECRET)` with payload `{ exp_id, expires_at }` and lasts 90 minutes. The server checks it without a database lookup, then checks that the experiment still exists.
- `POST /api/ingest` takes `Authorization: Bearer <token>` and `{ events: [{ type, body }] }`, at most 100 events. Types: `trace-create`, `trace-update`, `observation-create`, `observation-update`. The client creates the ids.
- Ingest is idempotent by id: creates ignore an existing id and updates change only the fields sent, so a retried batch is stored once. Every event may touch only the token's experiment. A bad event is reported as `{ index, error }` and does not cancel the rest of the batch.

## 7. Eval methodology

**Dataset.** 12 tiny JavaScript tasks, 4 of each of three types, each with starter files, tests and a reference solution (the plan was 8 to 10; see section 12):

- Code writing: write a small function; named tests for each rule, plus one table test of 40 to 50 extra cases.
- Bug fixing: fix a bug in a small multi-file project held as an in-memory file map; the tests are the ones it fails.
- Extraction: pull fields from messy text into JSON; the checker compares to expected values.

Write slightly unusual variants of common problems, since the model may have memorized the textbook versions.

**Task validation.** An item enters the dataset only if its starter code fails its tests and its reference solution passes them. A broken checker would silently ruin every score, so this is an eval of the eval. A mutant test also checks that the tests are strong enough: plausible wrong solutions (the reference with one mistake, or a bug-fixing item with one planted bug put back) must each fail.

**Setups**

- A, single_shot: one generation, no feedback.
- B, retry_loop: up to 3 attempts; after each failure the model sees the failing test output.
- C, tool_agent (Tier 2): tools read_file, write_file and run_tests, with a step limit of 6.

**Repeats.** Run each item 3 times per setup, because outputs vary.

**Scores and metrics.** The code evaluator records pass or fail plus a failure category as a score. Report pass rate by task type and overall; steps and tool calls per item; tokens per item and per solved item; latency. Show a Wilson score interval around each pass rate so readers can see when a difference is within noise.

**Comparing experiments.** Both experiments run the same items, so compare item by item: which flipped from fail to pass and which from pass to fail (the regression diff). Run a paired test (McNemar) on the flips. Report it in words, for example 'B fixed 8 items and broke 2'. As built (step 8): with repeats, an item's result is its pass fraction over counted runs, and the paired test is an exact sign test on fixed vs broken items, which is McNemar's test on items.

**Threats to validity (document in the README).** Small item count, one model, hand-written tasks, possible memorization, nondeterminism, JavaScript only. State these limits plainly alongside the results.

## 8. Design patterns

Use a pattern only where it makes the code simpler. A few patterns applied consistently beat many applied loosely.

| Pattern                        | Where                                                                                              | Why                                                                     |
|--------------------------------|----------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------|
| Strategy                       | Setups single_shot, retry_loop and tool_agent share one run interface                              | Adding a setup means adding one class, not editing the runner           |
| Adapter                        | Provider client behind a small interface: complete(messages) returns text, tool requests and usage | Swapping or adding providers touches one file                           |
| Factory                        | Evaluator factory builds a checker from the item's type and config                                 | New task types need no change to the runner                             |
| Decorator                      | trace(name, fn) wraps a function and records an observation around it                              | Instrumentation stays out of the business logic                         |
| Producer-consumer queue        | The tracing client buffers events and flushes them in batches                                      | The app never waits on tracing, and a slow server cannot stall a run    |
| Repository                     | All SQL lives in one data-access module                                                            | Routes stay readable, and tests can use an in-memory DB                 |
| Middleware chain               | Validation, daily cap and logging in Express                                                       | Cross-cutting rules in one place; a rate limiter can drop in here later |
| Retry with exponential backoff | Provider calls and ingest flushes on 429 and 5xx errors                                            | Survives free-tier limits without losing data                           |
| Template Method                | Run item lifecycle: open trace, attempt, grade, score, close                                       | All setups reuse the same skeleton                                      |

## 9. Security and safety

- Never commit keys, free ones included. Add .gitignore (with .env) before the first commit, and commit a .env.example with placeholders. Git history keeps deleted secrets.
- Keys and secrets live in the host's environment variables: GEMINI_API_KEY, DAILY_CAP and INGEST_SECRET. Non-secret configuration: GEMINI_MODEL, EXPERIMENTS_DAILY_CAP, DB_PATH.
- The Worker sandbox is best effort: remove fetch, XMLHttpRequest, WebSocket and importScripts inside the Worker, and kill it after a hard timeout (about 2 seconds) with terminate(). Document this limit.
- Harden the proxy and the ingest endpoint as described in section 6.
- Cap the stored text size per observation so a visitor cannot fill the database.

## 10. Deployment

- Build the React app, serve it from Express, and deploy as one web service. The host is Render's free plan, configured in `render.yaml` (see section 12 for why not Vercel).
- Free hosts often have ephemeral disks. Keep a committed seed JSON of datasets, setups, prompt versions and your saved experiments with their traces, and import it on startup if the database is empty (make the import idempotent).
- Add /api/health and set environment variables in the host dashboard.
- Deploy an empty skeleton first, then redeploy at every milestone.

## 11. Build steps

| Step | Output                                                                          | Done when                                                     |
|------|---------------------------------------------------------------------------------|---------------------------------------------------------------|
| 1    | API key and one successful call from Node                                       | A model reply prints from a Node script                       |
| 2    | Repo, .gitignore, Express + SQLite + React skeleton, deployed                   | The live URL loads                                            |
| 3    | traces and observations tables, /api/ingest, tracing client                     | One trace with two observations is stored and shown as a tree |
| 4    | Worker sandbox, dataset items with validation                                   | 3 items validate, and an infinite loop is killed              |
| 5    | Setup A experiment through the tracing client                                   | Scores are stored for every item                              |
| 6    | Setup B (retry loop)                                                            | A retry shows as child observations in the trace              |
| 7    | Full run of A and B, export seed JSON                                           | Seed committed, dashboard shows data                          |
| 8    | Compare view with the regression diff                                           | Two experiments side by side                                  |
| 9    | Tier 2: seeded prompt versions, Wilson intervals, then the tool agent (setup C) | Each added piece works end to end, or is cut                  |
| 10   | README and release hardening                                                    | A fresh clone runs and no secrets are in the git history      |

**Milestone checkpoint.** A deployed skeleton that has stored one real trace (step 3). If this is not met, reduce scope to the retry-loop eval bench with a basic trace viewer. If scope must shrink further, cut Tier 3 first, then Tier 2, and keep Tier 1 working.

## 12. Decisions and known limitations

Decisions made during the build that refine or change the first draft.

| Decision | Reason |
|---|---|
| Gemini is called with plain `fetch`, no SDK; model set by `GEMINI_MODEL` (currently `gemini-3.5-flash-lite`) | Full control and visibility of each request; becomes the Adapter |
| Host: Render free web service (`render.yaml`) | Vercel runs serverless functions, which cannot share or keep one SQLite file, so live traces and the daily cap would break |
| Node 22.x pinned; better-sqlite3 pinned to 12.x | better-sqlite3 13.2.0 segfaulted on Windows with Node 22 on the first `new Database()` |
| Ingest tokens are HMAC-signed, 90-minute lifetime | No database lookup per batch; long enough for a full run |
| `POST /api/experiments` is capped per UTC day | It is open (no accounts), so anyone can get a token |
| Postgres may replace SQLite later | All SQL is in `server/db.js`, so the switch stays in one file |
| Sandbox Worker is a real script URL (`/sandbox-worker.js`) with CSP `default-src 'none'; script-src 'unsafe-eval'` | Removing globals cannot block `import()`, which is syntax; the CSP makes the browser refuse every network and script load. Checked on `/sandbox` with a probe, and a control without the CSP shows that the probe catches a missing CSP |
| `postMessage` is removed inside the Worker as well, and the whole script is wrapped in one function | Generated code could otherwise post a fake passing result, or call or replace harness functions |
| Task files are validated in Node `worker_threads` during `npm test`, and generated code runs only in the browser Worker | Node cannot run a browser Worker. Validating there catches a broken item on every test run, and the server never runs model output |
| Dataset import upserts by id on every start | The committed `datasets/v1.json` stays the source of truth while items are being written |
| Extraction items keep a plausible wrong answer in `starter_files["answer.json"]` | Gives extraction a starter that must fail, like the code items |
| Extraction checks use one rule per field in `tests`: `text` (case and whitespace normalised, strings only) or `exact` | Names should not fail on capitalisation. Dates, times and numbers must follow the format the prompt states, because following the format is part of the task |
| A Markdown code fence around the whole extraction answer is removed before parsing; prose around it is `bad_format` | Models often fence JSON even when told not to. Prose still breaks "return only a JSON object" |
| `scores` has a `category` column | The dashboard breaks pass rates down by failure category; a real column keeps those queries simple |
| `/api/llm` takes the experiment token and only `{ item_id, followups }`; the server builds the whole prompt | The proxy cannot be used as a chatbot, model calls are tied to capped experiments, and the client cannot change the system prompt |
| Prompt versions hold task framing only; output-format rules come from code next to the parser (`answerFormat.js`) | A prompt edit cannot silently break parsing and turn every result into `bad_format` |
| Code answers use `File: <path>` plus a fenced block per file | Models produce this reliably; code inside JSON strings often breaks on escaping, which would measure escaping instead of the task |
| `DAILY_CAP` defaults to 20 and counts every provider call, retries included; the runner waits 13 s between calls | The current free-tier key allows 20 calls a day and 5 a minute |
| 180 s per model attempt; timeouts are never retried; provider attempts are shown as children of the generation | In the first real run, 60 s was too short for this thinking model. Retrying timeouts used 10 of 19 calls and turned 2 runs into `api_error`, and the retries were invisible in the trace |
| Rate-limit waits happen outside traces and observations | Otherwise every latency would include the wait (a bug caught in a browser check, now covered by a test) |
| Steps 5 and 6 used the 3 draft items; step 7 added 6 harder ones (ids 4 to 9), for 9 items, 3 of each type | The prompt format, answer parsing and retry feedback were settled on 3 items first. The new items are unusual variants with traps (cut words that must start a new line, house rules for version order, three interacting bugs, relative dates, European number format) |
| Dataset hardening (Tier 2): `datasets/v1.json` is edited in place. Items 2, 3, 5 and 9 were replaced (scheduler with 4 bugs, purchase-order thread, `parseCsv`, shift roster) and items 10 to 12 added (`evaluate`, paginated feed with 3 bugs, flight itinerary with time zones), for 12 items, 4 of each type | The old items ran near the ceiling (A 93%, B 100%). Editing in place keeps one dataset; it is safe only because every experiment on the old items is replaced by the new seed before release (see "Dataset edits change history") |
| Code items have a table test of 25 to 50 extra cases, worked out from the reference solution and written into the item | Answers that pass a few hand-written cases by luck are caught, and the item file stays the whole truth (no generator at test time) |
| `test/mutants.test.js`: 32 plausible wrong solutions across the 8 code items must each fail, and must parse | Proves the tests catch the mistakes they were written for, with each planted bug on its own. A mutant that does not parse would pass this check for the wrong reason |
| No pass-rate target for the hard items; the difficulty check (A and B, 1 repeat) was used only to find flaws in the items, not to tune difficulty | Results stay raw. The check found one flaw: item 12 said to use the UTC offsets for each flight but not for `total_minutes`, so the model's local-clock total was a fair reading. The sentence was fixed; no item was changed because the model failed it |
| Prompt versions: v2 ("self-check") is v1 plus one sentence: "Before you answer, go through the task's rules one by one and check your answer against each of them." It runs only in setup A2 (single shot) | One change at a time: A against A2 differs only in that sentence, so any difference comes from the prompt. The difficulty check showed mostly stated rules being missed, which this sentence targets |
| A prompt version and a setup are never edited once used; a change is a new prompt id and a new setup id. An experiment's prompt is read through its setup | No schema change. Editing a used prompt or repointing a setup would silently change what old experiments say they ran with |
| The home page, experiment page (with the template text) and compare page show each experiment's prompt; compare notes when prompts or models differ; `GET /api/prompts` lists the versions | A reader can see exactly what changed between two runs |
| B keeps `max_attempts` at 3 | In the difficulty check, items 4 and 9 passed only on attempt 3. A third attempt costs a call only when the second one fails |
| Every rule a test depends on is stated in the item's prompt, and for bug-fixing items every planted bug is caught on its own | A test for an unstated rule measures guessing. Checked by hand per item and by putting each bug back into the reference on its own |
| Extraction strings are compared in Unicode NFC form; accents stay required | The same letter can be one code point or a letter plus a combining accent; both must match, but "Tomas" is not "Tomás" |
| Saved experiments are exported with `npm run export-seed -- --db <path> <ids>` to `seed/experiments.json` and imported on startup only when the database has no experiments. Rows keep their ids; existing ids are skipped | A fresh Render disk shows results at once. Importing only into an empty database never mixes the seed with live runs, and keeping ids keeps trace links stable |
| The seed holds the final full runs on the 12 hardened items (`gemini-3.5-flash-lite`, 3 repeats): #1 A (prompt v1), #2 B (prompt v1), #3 A2 (prompt v2). It replaced the step 7 seed (A and B on the old 9 items). The seed test checks that every experiment covers every item and that each trace ran on the item's current text | One model and one dataset version, so the demo never invites comparing runs that are not comparable |
| Runs scored `api_error` are reported separately and left out of the pass rate, the averages, the by-type numbers and the A/B comparison | A provider outage (for example HTTP 503) is not a model result; counting it would blame the setup for the provider |
| Model time counts only successful model calls | A failed call has no successful time; counting its span would mix outage time into the model's speed |
| The home page shows per experiment: pass rate, turns per run, tokens per run, tokens per solved run (all tokens of counted runs divided by runs passed) and model time per run. The experiment page adds pass rate by task type and failure counts by category | The design's metrics, kept apart from the step 8 comparison view. Wilson intervals stay in Tier 2 |
| Evaluators are nested under the generation they graded; attempts are siblings under the trace (setup A has the same shape) | No schema change: `parent_id` already supports it. Each answer sits next to its own test result, and A and B traces read the same way |
| Retry feedback: code items get the failing test names and assertion messages (at most 10, each cut to 300 characters) and console output; extraction items get only the names of wrong fields, never expected values; a bad format gets the parser error and the format rules again. Capped at 4000 characters | The model should learn what failed, not be handed the answer. Showing expected values would turn B into copying, and A against B would no longer be a fair comparison |
| B retries after any failure, up to `config.max_attempts` (3), and never after `api_error`; the score is the last attempt's result and category | A failed model call has no answer to give feedback on, and retrying it would spend quota on the same request |
| `max_attempts` must be 1 to 4; follow-up messages may be up to 20 KB each | Each retry adds 2 follow-ups and `/api/llm` allows 6. A follow-up can be the model's previous answer, which can be longer than the 8 KB limit set in step 5 |
| Model switched from `gemini-3.8-flash` to `gemini-3.5-flash-lite`; `DAILY_CAP` set to 500 | The flash-lite free tier allows 500 calls a day instead of 20, so a full step 7 run fits in one day. Experiments record their model, so earlier runs stay labelled and are not compared with new ones |
| The experiment table shows model time, test time, wait time and total for each run | In setup B the trace includes the rate-limit wait between attempts, so total time alone made B look slow. Wait time is the trace time not covered by any attempt or test run, computed by the server from the observations, so it also works for old traces |
| The regression diff and its paired test are built in step 8 (Tier 1) | The scope table listed them under Tier 2 while build step 8 and CLAUDE.md asked for them; the test is small, and without it the plain-words result has nothing behind it |
| Items are compared by pass fraction over counted runs: higher in B is "fixed", lower is "broken", equal is "same"; an item with no counted run on one side is "no data" and left out. The paired test is an exact two-sided sign test on fixed vs broken items (McNemar's test applied to items) | Uses every repeat without pairing runs by an arbitrary repeat number, and handles API errors by counting only real results. Pairing by repeat would treat the runs of one item as independent and overstate the evidence |
| Two experiments can be compared only on the same dataset; setups and models may differ, and the page notes a model difference | Items must match to be paired. Comparing two models on one setup is a real use case for a model-agnostic workbench |
| The compare page keeps its choice in the URL (`/compare?a=1&b=2`), with A as the baseline | A comparison can be shared as a link |
| Tier 2 is limited to Wilson intervals and seeded prompt versions; setup C (tool agent) is set aside for now | Keeps the remaining work to what can be finished and checked well. The schema already allows `tool` observations and `step_limit`, so C can be added later without a migration |
| Remaining work, in order: Wilson intervals, dataset hardening, prompt versions with a new seed (A, B and each prompt version on the final dataset), UI touches, then step 10 (README and release hardening). Work stays on `main`; `v1` is tagged when it is all done | Prompt-version runs must use the final dataset, or they would have to be run again; documentation comes last so it describes the final state |
| Every pass rate shows a 95% Wilson interval over runs, for example "25 / 27 (93%, 77–98%)", on the home, experiment and compare pages | The standard interval the design asks for; it stays inside 0..1 and works at 0% and 100% and for small samples |
| Step 10: README for a first-time reader (results, limits, quick start, how it works, API, security notes); MIT license; version 1.0.0; no git tag (your choice) | The design asks for a README with the results and threats to validity. The license lets others reuse the code with credit |
| `.env.example` leaves `GEMINI_API_KEY` and `INGEST_SECRET` empty, enforced by a test | Found by the fresh-clone check: the old 33-character placeholder secret passed the 32-character check, so an unedited copy would sign ingest tokens with a secret published in the repo |
| `/api/llm` without a model answers 503 with kind `not_configured`, and the runner stops on it | Without a kind the runner treated it as a one-off failure and went on, spending about 8 minutes on 36 API errors |
| Release check: every blob in the git history (all refs) was compared with the real key and ingest secret and searched for key patterns before tagging; a one-time scan, not a script | Meets "no secrets in the git history" without new code; recorded in Notes.md |
| The experiment page shows the exact system prompt (template plus format rules, per task type) with lines new since the previous version highlighted; the compare page shows both prompts side by side when they differ. Stats are tiles (pass rate with its range, counted runs, API errors) plus small tables by task type and by failure, on the experiment and compare pages | The prompt is what A against A2 is about, so it should be visible, not folded away. One `buildSystemPrompt()` serves the server and the pages, so they cannot disagree. The old one-line stats were hard to scan |
| The home page shows a model badge: the model new runs use, from `/api/health` (the name only, never the key), and whether the listed results came from it; with no key it says model calls are disabled | The model is the main thing a result depends on. Reading it from the server, not from old experiments, keeps the badge true after a model switch, in line with the model-agnostic direction |
| A rate-limited item run is scored `api_error`, then the runner waits 60 s between traces and runs the same item and repeat again, up to 3 times, before stopping; the daily cap stops at once | A per-minute limit clears on its own, so stopping lost a long run for nothing. Waiting between traces keeps the wait out of every observation. Retrying a cap would only fail again |
| `/run` shows the expected time before a run (call interval plus 1 to 5 s per call; B's high end assumes every item uses all attempts) and the time left during it, measured from the runs done so far | Runs take 10 to 30 minutes and need the tab open, so a visitor should know before starting. The range covered all three measured seed runs |
| A stopped run is explained in plain words: which limit was hit (server cap, provider quota, experiments per day), that finished runs are saved, and when the limit resets | The raw error ("model rate limit reached…") did not say what to do |
| UI: a nav bar on every page, a "Limitations & future" page (a short version of `future.md`), key comparisons on the home page picked by setup rather than by experiment id, a trace header with the result and a link back to its experiment, and a loading hint about the free server's cold start | Visitors land on the deployed demo without context. Picking comparisons by setup keeps the links right after a new seed |
| Repeats stay at 3 per item and setup | Repeats measure run-to-run variation on the same item; the paired comparison counts items, so more items help more than more repeats |

**Known limitations**

- **Ephemeral disk.** Render's free disk is wiped on every restart, including after the service sleeps when idle (about 15 minutes). Live traces are lost, and the daily counters reset, so the experiment cap is weaker than it looks. The committed seed import (step 7) restores the demo data, not live runs.
- **Open experiment creation.** Anyone can create an experiment and get an ingest token. The daily cap, the 100-event batch limit, the 20 KB text cap and the per-experiment token scope limit the damage; they do not prevent abuse.
- **Cold starts.** The free plan sleeps when idle, so the first visit can take 30 to 60 seconds.
- **Slow or overloaded model.** During step 1 the model returned HTTP 503 (high demand) and one call took over a minute. `/api/llm` needs a request timeout as well as retries with backoff.
- **Best-effort sandbox.** See section 9. The Worker removes network APIs, runs under a CSP that blocks network and script loading, and is killed after 2 s, but it is not a security boundary like a container. Not covered: memory exhaustion (a huge allocation can crash the tab before the timeout), and CPU use within the 2 s.
- **The grader shares a realm with the code.** Code under test runs in the same JavaScript realm as the harness. The harness keeps private copies of the builtins it compares with, and hides its own functions, but code that patches other builtins (for example `Array.prototype`) could still interfere with the tests. This is best effort against an unlikely attack, not a guarantee.
- **The CSP depends on the browser.** The blocking was verified in Chromium (Edge). Other browsers should apply a worker's own CSP header too, but this has not been tested.
- **Model quota.** With `gemini-3.5-flash-lite` the key allows 500 calls a day (it was 20 with `gemini-3.8-flash`). A full run of A and B (12 items, 3 repeats) needs 72 to 144 calls, which fits in one day. The runner still waits 13 s between calls, so the B run takes up to about 25 minutes plus thinking time, inside the 90-minute token lifetime. Our daily count resets at 00:00 UTC, while Google's resets on its own schedule, and local and deployed servers keep separate counts for the same key.
- **Seeded results (12 items, 3 repeats).** A (v1) passed 18 of 33 counted runs (55%, 38–70%), B (v1) 24 of 33 (73%, 56–85%), A2 (v2) 19 of 36 (53%, 37–68%); A and B each had 3 API errors, not counted. B fixed 5 items and broke none (sign test p = 0.06): suggestive, not significant with 12 items. Prompt v2 fixed 1 item and broke 1 (p = 1): no evidence that the self-check sentence helps, and it used about 50% more tokens per run (2122 against 1395) and more model time (8.5 s against 5.1 s). Items 10 and 12 were never solved by any setup.
- **Results were near the ceiling on the old items.** In the step 7 seeded runs, A passed 25 of 27 runs (93%) and B 26 of 26 counted runs (100%, plus 1 API error). B fixed 4 first attempts with one retry each, all on items 1 and 4; every other item passed first time. With so few failures the comparison showed the method, not a proven effect. On the 12 hardened items the difficulty check (1 repeat) gave A 7 of 12 and B 8 of 11 counted runs (plus 1 API error).
- **Items were checked against this model.** One setup A run (1 repeat) was used to check that the step 7 items were not all solved before the full run, and one A and one B run (1 repeat) were used on the hardened items. This tunes the dataset to one model's weak spots; it is still fair for A against B, which run the same items, but pass rates from another model are not comparable.
- **Provider outages happen.** During the B run the provider returned HTTP 503 several times; the adapter's retries recovered 3 calls, and 1 run ended as `api_error`.
- **Ceiling effect (step 5).** In the first real setup A run (with `gemini-3.8-flash`), every call that returned an answer passed, and an audit confirmed that the grader is sound: re-grading matched, every deliberately broken answer failed, and unseen inputs passed. The 3 draft items are too easy for this model, so setup B would have nothing to improve. The items added in step 7 must be harder.
- **Wait time is a remainder.** It is the trace time not covered by any attempt or test run, so a few milliseconds of runner overhead count as wait. A failed provider attempt and its backoff are inside the attempt's span, so they count neither as model time nor as wait; then model + test + wait is less than the total.
- **Wilson intervals treat runs as independent.** The 3 repeats of an item are not independent (an item the model always solves counts three times), so the true range is wider than shown. The tooltips say so.
- **Small dataset.** With 12 items the comparison demonstrates the method rather than proving a difference. For example, if B fixes 5 items and breaks none, the exact McNemar p-value is still about 0.06, and a 70% pass rate over 30 runs has a Wilson interval of about 52% to 83%.
- **Dataset edits change history.** Editing an item in `datasets/v1.json` also changes it for experiments that already ran. Give an item a new id when its meaning changes. The one exception is the dataset hardening before release 1.0.0: items 2, 3, 5 and 9 kept their ids with new content, and the old experiments were dropped from the seed. A local database that still holds runs on the old items shows them against the new prompts.
