# Build notes

A study log of every build step: what it does, how it works, why it was done this way, the alternatives we turned down, and the bugs we found. `design.md` says *what* the system is; this file says *how we got here and why*. Updated at the end of every step.

Each step has the same parts:

- **What**: what the step adds, in one or two lines.
- **How**: the moving parts and the files to read.
- **Why**: the reasoning behind the choices.
- **Alternatives**: the options we considered and why we did not pick them.
- **Bugs**: what went wrong, its cause, the fix, and the test that now guards it.
- **Verify**: how to check the step yourself.

---

## Step 1: API key and one model call from Node

**What.** A Node script (`npm run hello`) that calls Gemini once and prints the reply.

**How.** Plain `fetch` to the Gemini REST endpoint. The key comes from `.env` (`GEMINI_API_KEY`) and is never printed. The model is set by `GEMINI_MODEL`.

**Why.** It proves the key, the model id and the network path before anything else depends on them. Using plain `fetch` instead of the SDK means we see the exact request and response, which later became the Adapter in `server/llm/gemini.js`.

**Alternatives.**
- The official SDK: less code, but it hides requests, retries and timeouts, which we later needed to control.
- Calling the model from the browser: this would expose the key, so we ruled it out from the start.

**Bugs.** During testing the model returned HTTP 503 (high demand), and one call took over a minute. This is why `/api/llm` later got a timeout and retries.

---

## Step 2: Repo, skeleton, deploy

**What.** An Express server that also serves the built React app, a SQLite database, `.gitignore` before the first commit, and a Render deploy.

**How.**
- One root `package.json`, with `server/` and `client/` folders.
- `server/index.js` starts the app, and `server/app.js` builds it, so tests can start it on a random port.
- `render.yaml` describes the Render service.

**Why.**
- One deployable service is the simplest thing to run and to explain.
- SQLite needs no extra service.
- All SQL lives in `server/db.js` (the Repository pattern), so switching to Postgres later touches one file.

**Alternatives.**
- **Vercel:** rejected. Its serverless functions run on many short-lived instances that cannot share or keep one SQLite file.
- **Two package.json files** (one for the client, one for the server): rejected as extra ceremony for a small project.
- **Postgres now:** deferred. It is more setup, and the first priority is a working system.

**Bugs.** better-sqlite3 13.2.0 crashed (segfault) on Windows with Node 22 at the first `new Database()`.
- Fix: pin better-sqlite3 to 12.x and Node to 22.x.
- Guard: `test/db.test.js` opens a database.

---

## Step 3: Traces, observations, `/api/ingest`, tracing client

**What.** Tables for traces and observations, a protected batch-ingest endpoint, a browser and Node tracing client, and a trace tree viewer.

**How.**
- **Experiment and token.** `POST /api/experiments` creates an experiment and returns a signed token:
  - The token is `base64url(payload).HMAC-SHA256(payload, INGEST_SECRET)`, and it lasts 90 minutes.
  - The route is capped per UTC day by `server/middleware/dailyCap.js`.
- **Ingest.** `POST /api/ingest` (`server/ingest.js`) checks the token and accepts up to 100 events.
  - Inserts ignore ids that already exist, and updates change only the fields sent, so sending the same batch twice is harmless (idempotent).
  - Bad events come back as `errors` without cancelling the batch.
- **Tracing client.** `client/src/tracing/client.js` works like this:
  - It queues events in memory and flushes them every 2 s or at 20 events.
  - It retries with backoff, caps the queue, and never throws into your code.
  - `observe(opts, fn)` wraps a function and records it as an observation.
- **Viewer.** `server/tree.js` builds the tree, ordering siblings by `started_at`. `client/src/TraceView.jsx` shows it.

**Why.**
- **Signed token instead of a token table:** no database lookup per batch, and the token expires on its own.
- **Client-made ids and idempotent ingest:** a retried batch never creates duplicates.
- **`started_at` and `ended_at` in addition to `latency_ms`:** the tree needs an order, and latency alone cannot give one.
- **Text cut at 20 KB with a `truncated` flag:** this bounds storage and shows plainly that data was cut.
- **`parent_id` must already exist in the same trace:** this makes cycles impossible.

**Alternatives.**
- **Open ingest:** rejected. Anyone could write traces.
- **API keys per user:** too much for a tool without accounts.
- **A token stored in a table:** works, but costs a lookup per batch and needs cleanup.
- **The name `trace(name, fn)` from the design:** renamed to `observe`, because it records an observation, not a trace.

**Bugs.** A tracer test passed `fetch: undefined`, which silently fell back to the real `fetch`.
- Fix: the test passes `null`.

---

## Step 4: Worker sandbox and dataset items

**What.**
- Generated code runs in a locked-down browser Web Worker with a 2 s kill.
- There are 3 validated dataset items (code writing, bug fixing, extraction) and a `/sandbox` page that runs escape probes.

**How.**
- **Shared harness.** `client/src/sandbox/harness.js` is a mini `require`, an `assert`, and failure categories. It is used both in the browser Worker and in Node tests.
- **Worker script.** The server builds `/sandbox-worker.js` from the harness and `worker-main.js`:
  - It wraps the whole script in one function, so no harness name is a global.
  - It serves the script with the CSP `default-src 'none'; script-src 'unsafe-eval'`.
- **Lockdown.** `lockdown` deletes `fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`, nested workers and `postMessage` along the whole prototype chain. The Worker refuses to run if any of them is still reachable.
- **Fresh Worker and hard limit.** `runInSandbox.js` starts a fresh Worker per run and calls `terminate()` after 2 s.
- **Items.** Items live in `datasets/v1.json` and are imported on every start by upsert (`server/datasets.js`).
- **Validation.** `npm test` checks every item: its starter must fail, and its reference must pass. Node runs only our own task files (`test/support/nodeSandbox.js`), never model output.
- **Extraction checking.** Answers are checked with one rule per field:
  - `text` ignores case and extra whitespace.
  - `exact` must match exactly, for dates, times and numbers.
  - A code fence around the whole answer is stripped before parsing.

**Why.**
- **Why the CSP:** deleting globals cannot block `import()`, because that is syntax, not a function. A CSP makes the browser refuse every network and script load.
- **Why `postMessage` is removed and capture-before-lockdown is used:** otherwise generated code could post a fake "passed" result.
- **Why "the starter must fail and the reference must pass":** an item that cannot fail, or cannot be solved, measures nothing.

**Alternatives.**
- **A server-side container sandbox:** much safer, but much more infrastructure. Deferred to v2.
- **A Blob-URL Worker:** it cannot carry its own CSP header, so `import()` would stay open.
- **iframe sandboxing:** heavier, and it is harder to kill a runaway loop reliably than with `terminate()`.

**Bugs.**
- **Leaked globals.** Top-level `const`s in a classic Worker script were visible to code run with `new Function`.
  - Fix: wrap the script in one function.
  - Guard: a `vm` test.
- **Forged results.** Generated code could call `postMessage({ passed: true })`.
  - Fix: capture the real sender first, then block `postMessage`.
  - Guard: a probe on `/sandbox`.
- **False timeouts.** Headless Edge with `--virtual-time-budget` produced fake timeouts.
  - Fix: switch to a real-time Chrome DevTools Protocol script for browser checks.

---

## Step 5: Setup A experiment

**What.** A `/run` page runs every item 1 to 3 times with setup A (single shot), traces everything, and stores one `pass` score per run with a failure category.

**How.**
- **The proxy.** `POST /api/llm` (`server/llmRoute.js`) needs the experiment token and takes only `{ item_id, followups }`.
  - The server builds the system prompt (the setup's template plus `formatInstructions`) and the task text (`renderTask`).
  - It checks `DAILY_CAP` before every provider call.
- **The answer format.** Code answers use a `File: <path>` line and a fenced block, parsed by `client/src/runner/answerFormat.js`.
- **The lifecycle.** `runItem.js` runs one item: open the trace, attempt, grade, score, close (Template Method). Setups are strategies in `runExperiment.js`'s `STRATEGIES` table.
- **Rate limits.** The runner waits 13 s between calls (the free tier allows 5 a minute). The wait happens outside every observation.
- **Model call errors.** A failed call is scored `api_error`. A cap or rate-limit error stops the run.

**Why.**
- **Why the server builds the prompt:** the proxy cannot be used as a free chatbot, and the client cannot change the system prompt.
- **Why format rules live in code next to the parser, not in the prompt table:** a prompt edit cannot silently break parsing.
- **Why `File:` blocks instead of JSON:** code inside JSON strings breaks on escaping, so we would be measuring escaping instead of the task.
- **Why a `category` column:** the dashboard breaks down failures by category, and a real column keeps those queries simple.

**Alternatives.**
- Letting the client send the whole prompt.
- JSON answers for code.
- Storing the category inside a comment field.
- Running the runner on the server. That would mean running untrusted code on the server.

**Bugs.**
- **"Not found" on `/run`.**
  - Cause: an old `npm start` process, started before step 4, was serving the new `dist/` but did not have the new routes.
  - Fix: restart the server. Unknown `/api` routes now answer "no API route for METHOD path … restart the server".
  - Guard: a test.
- **Wait time counted as latency.** The 13 s wait ran inside the trace and the generation, so every latency was 13 s too long.
  - Fix: move the wait outside the observations.
  - Guard: a regression test.
- **"Every answered call passes" (your concern).**
  - Audit: re-grading matched, every deliberately broken answer failed, and unseen inputs passed. The grader is sound; the items are too easy (a ceiling effect, handled in step 7).
  - The real damage: a 60 s timeout plus retries used 10 of 19 calls and turned 2 runs into `api_error`, and the retries were invisible in the trace.
  - Fix: 180 s per attempt, never retry a timeout, return an attempt log, show each provider attempt as a child of the generation, and use the successful attempt's latency.
  - Guard: a test.

---

## Step 6: Setup B (retry loop)

**What.** Setup B gives the model up to 3 attempts per item. After a failed attempt, the model sees its previous answer plus feedback about what failed, and tries again. Done when a retry shows in the trace.

**How.**

1. **One shared lifecycle, a new strategy.**
   - `client/src/runner/setups/retryLoop.js` is about 20 lines. It loops:
     1. `ctx.generate(followups)` asks the model.
     2. `ctx.grade(reply)` runs the tests.
     3. On a pass, or after the last attempt, it stops.
     4. Otherwise it appends `[assistant: previous answer, user: feedback]` to `followups` and loops.
   - It is registered as `retry_loop` in `STRATEGIES` (`runExperiment.js`).
   - `runItem.js` was not restructured. It only passes `setup` in `ctx` and nests each evaluator under its generation.
2. **Trace shape.** Every model turn is a generation named `attempt N` directly under the trace, with its evaluator nested under it:
   ```
   trace: item 2 (bug_fixing)
   ├─ generation  attempt 1      (wrong answer)
   │   └─ evaluator  run tests   passed: false
   └─ generation  attempt 2      (fixed answer)
       └─ evaluator  run tests   passed: true   ← the score links here
   ```
   Setup A has the same shape with one attempt. Provider retries from step 5 are still child generations under their attempt.
3. **Feedback.** `client/src/runner/feedback.js` → `buildFeedback(item, result)`:
   - **Code items, failed tests:** "N of M tests failed", the failing test names with their assertion messages (at most 10, each cut to 300 characters), and console output (500 characters).
   - **Syntax error or timeout:** its own short message.
   - **Extraction:** only the *names* of wrong fields ("These fields are wrong: room, start") and any extra keys. It never shows expected values.
   - **Bad format:** the parser's error plus the full format rules again.
   - The whole text is capped at 4000 characters.
4. **Limits.**
   - `max_attempts` comes from the setup's `config` in `seed/setups.json` (seed value 3). `server/setups.js` only accepts 1 to 4, because each retry adds 2 follow-up messages and `/api/llm` allows 6.
   - Follow-up messages may be up to 20 KB (up from 8 KB), because one of them is the model's full previous answer.
5. **The run page.** It shows "Run (up to N model calls)" using `maxCallsPerRun(setup)`, and logs "PASS after 2 attempts".

**Why.**
- **Nested evaluators instead of a flat list:** each answer sits next to its own test result, so a reader sees exactly which attempt failed and why. It needed no schema change, because `parent_id` already supported it.
- **Retry on any failure, not just test failures:** a bad format or syntax error is also something the model can fix when told.
- **No retry after `api_error`:** there is no answer to give feedback on, and retrying would spend quota on the same request.
- **Never show expected values:** if feedback said "room should be Juniper", B would just copy the answer, and A vs B would measure copying, not self-correction. Failing test messages for code items show what went wrong on a given input, which is what a developer sees in a test run.
- **The score is the last attempt's result:** B is judged on where it ends up, which is the question B asks ("does feedback help?").
- **The previous answer goes back into the conversation:** the model can build on it instead of starting over, as a person reading test output would.

**Alternatives.**
- **Trace shape:**
  - (b) A flat list (generation, evaluator, generation, evaluator). Simpler, but the reader has to pair them up by order.
  - (c) An `attempt` span wrapping each generation and evaluator. The clearest grouping, but it is a new observation type and changes setup A's traces, which you did not want.
- **Feedback:**
  - (b) Show expected values as well. More helpful, but it leaks the answer.
  - (c) Pass or fail only. Honest, but it barely helps, so B would be close to "A run three times".
- **When to retry:**
  - (b) Only on test failures, not format errors.
  - (c) Retry on `api_error` too. It wastes quota on the same failing request.

**Bugs.**
- **Two tests broke on purpose.** After evaluators were nested, two runner tests still expected the old flat shape. They were updated, and the new tests cover the nested shape.
- **Total time made B look slow.** A trace's total time in setup B includes the 13 s wait between attempts. The wait sits between observations, never inside one, so per-generation latency was correct, but the experiment table's "Time" column for item 2 showed 14.1 s for about 0.6 s of real work.
  - You chose (b): show both. The table now has **Model time** (the attempts' `latency_ms`, i.e. the successful provider call as timed by the server), **Test time** (the evaluators), **Wait time** and **Total**.
  - How wait time is computed: total trace time minus the spans of every attempt and test run, so what is left is the gap between steps. It is computed in SQL (`getExperimentTraces` in `server/db.js`) from data we already store, so no runner change and no schema change, and it works for old traces too.
  - Alternatives: (a) show only model + test time (hides that B waits); (c) leave it and document it (misleading at a glance); record the wait explicitly from the pacer (exact, but needs a new field on traces).
  - Guard: the retry-loop wait test checks that a 400 ms pacer shows as about 400 ms of wait time and not as model time, and that a first-try pass has no wait.

**Tests added.**
- `test/feedback.test.js`:
  - Only failing tests are listed.
  - Extraction feedback never contains "Juniper", "14:30" or the word "expected".
  - Bad format repeats the rules.
  - The caps hold.
- `test/retryLoop.test.js`, using a scripted fake model that answers per attempt:
  - Wrong then right gives 2 attempts, each with its own evaluator, and the score links to the second.
  - The retry request contains [user, assistant, user] in order, without the answer key.
  - A first-try pass makes exactly one call.
  - Never right gives exactly 3 attempts and keeps the last category.
  - An `api_error` on a retry ends the item.
  - The wait between attempts is not inside any latency.
- `test/scores.test.js`: `max_attempts` outside 1 to 4 is rejected.

**Model switch (during step 6).** We moved from `gemini-3.8-flash` (20 calls a day) to `gemini-3.5-flash-lite` (500 a day), and set `DAILY_CAP=500` in `.env` and `render.yaml`.
- Why: at 20 a day the step 7 run (about 120 calls) needed 6+ days. At 500 it fits in one day.
- What to keep in mind: earlier experiments used the other model. Each experiment records its model, so do not compare across models. A lite model may also be weaker, which may help with the ceiling effect.
- The 13 s wait between calls was kept, since we have not confirmed this model's per-minute limit.
- Checked with one real call (`npm run hello`).

**Verify.**
1. `npm test` (122 tests).
2. Restart the server (`npm run dev` or `npm start`), open `/run`, choose "B: retry loop" and 1 repeat. It costs 3 to 9 real model calls.
3. Because the items are easy, the real model will probably pass on attempt 1, so you may not see a retry with it. The retry path was checked in a real browser with a fake model:
   - item 2 showed "PASS after 2 attempts";
   - item 3 showed "fail (wrong_output) after 3 attempts";
   - item 2's trace showed `attempt 1 → run tests` and `attempt 2 → run tests`.
