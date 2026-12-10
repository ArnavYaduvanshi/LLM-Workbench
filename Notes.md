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

---

## Step 7: Harder items, full run of A and B, seed export, dashboard

**What.** The dataset grew from 3 to 9 items. Both setups ran on all of them with 3 repeats on the real model. The two runs were saved as a committed seed that a fresh database loads on startup. The home and experiment pages now show the headline numbers. Done when the seed is committed and the dashboard shows its data on an empty database.

**How.**

1. **Six new items** (`datasets/v1.json`, ids 4–9, two per type), unusual variants with traps:
   - #4 `wrapText`: a cut word must start a new line; later words may join its last piece.
   - #5 `compareVersions`: house rules (`v` prefix, missing parts = 0, pre-release order, case-insensitive text parts, build info ignored).
   - #6 a 3-file shopping cart with three interacting bugs: floored cents, discount order, changing the caller's data.
   - #7 an LRU cache with expiry, four bugs. Time comes from an injected `now()`, so the tests never use the real clock.
   - #8 an email thread where the workshop moves twice ("Thursday next week" from a Tuesday, "a quarter past one in the afternoon").
   - #9 a German/English invoice (`2.523,20 €`, "net 30" from 28.02, amount after a deposit).
2. **Checking the items beyond "the starter fails".**
   - For #6 and #7, each bug was put back into the reference on its own, and each one alone makes a test fail.
   - Weekday and date arithmetic were checked with code.
   - At your request, every test was mapped to the prompt sentence that states its rule. Six sentences were added or reworded (#1, #2, #4, #5, #6, #9).
3. **Checker:** strings compared in NFC form, so a decomposed "á" matches, but accents stay required.
4. **Difficulty check.** One setup A run with 1 repeat (9 calls): 8 of 9 passed, and #1 failed with `wrong_output`. You chose to run anyway rather than harden more items.
5. **The full run** was done locally in headless Edge on `/run`, against `data/seed-run.db`: A, then B, 3 repeats each. It used about 64 provider calls, under the temporary `DAILY_CAP=350`.
6. **Seed.**
   - `npm run export-seed -- --db data/seed-run.db 1 2` writes `seed/experiments.json` (531 KB). The SQL is in `server/db.js` (`exportExperimentRows`, `insertSeedRow`, with fixed column lists in `SEED_COLUMNS`) and the rules are in `server/seed.js`.
   - `server/index.js` calls `importSeed(db)` on startup. It imports only when the experiments table is empty, keeps ids, and skips ids that already exist.
   - Before committing, the seed was checked to contain neither the API key nor the ingest secret.
7. **Dashboard.**
   - `listExperiments` adds pass rate, turns per run, tokens per run, tokens per solved run and model time per run.
   - `getExperimentSummary` gives pass rate by task type and failure counts by category, returned as `summary` from `GET /api/experiments/:id`.
   - `client/src/format.js` holds `passRate`, shared by both pages.

**Results** (`gemini-3.5-flash-lite`):

| | Pass rate | Turns / run | Tokens / run | Tokens / solved | Model time / run |
|---|---|---|---|---|---|
| A: single shot | 25/27 (93%) | 1.0 | 1017 | 1099 | 1.7 s |
| B: retry loop | 26/26 (100%) + 1 API error | 1.2 | 1346 | 1346 | 2.3 s |

- A failed only #4, twice (`wrong_output`).
- B failed attempt 1 four times (#1 twice: once `syntax_error` and once the "start at index 0" mistake; #4 twice). Each was fixed by one retry after the feedback named the failing tests.
- One B run (#6, repeat 2) got HTTP 503 on all 3 provider attempts and is an `api_error`.
- In plain words: one retry fixed every real model failure, at about a third more tokens per run. The difference rests on 4 runs, so it shows the method, not a proven effect.

**Why.**
- **Harder items before the full run:** the 3 draft items were at the ceiling, so B had nothing to fix.
- **Every tested rule stated in the prompt:** a test for an unstated rule measures guessing, not ability.
- **Import the seed only into an empty database:** a fresh Render disk shows results at once, and your local database with live runs is never touched.
- **Keep the original ids:** trace links stay stable. SQLite's AUTOINCREMENT moves past imported ids, so new experiments never clash (tested).
- **Only the two final runs:** one model and one dataset version, so nobody compares runs that aren't comparable.
- **`api_error` reported apart (your choice):** an outage is the provider's failure, not the setup's.
- **Model time counts only successful calls (your choice):** a failed call has no successful time, and counting its span mixed outage time into the average (8.3 s for the 503 run).

**Alternatives.**
- **Items:** harden more after the difficulty check (more room for B, but more tuning to one model), or skip the difficulty check.
- **Seed import:** upsert on every start like the dataset (always present, but mixes with live runs and ids can clash), or renumber seeded experiments from 1.
- **Dashboard:** a separate `/dashboard` page. It would overlap with step 8's comparison view.
- **Seed contents:** also include the step 5 and 6 runs. That's more history, but another model and only 3 items.
- **The 503 run:** rerun B for a clean run. That means replacing data after seeing it.

**Bugs and fixes.**
- **Runner tests broke when the dataset grew.**
  - Cause: their scripted fake model answers only items 1–3, so 7 tests failed with 9 items.
  - Fix: `startServer({ seedItems: [1, 2, 3] })` imports only those items from the real dataset.
- **A timing test I wrote in step 6 was wrong.**
  - Cause: it assumed the whole 400 ms pacer interval is wait time. The pacer spaces call *starts*, so the real wait is 400 ms minus attempt 1's own work. It passed only while the machine was fast.
  - Fix: the tracer takes a `now` option. The test shares one fake clock between the pacer and the tracer, so the wait is exactly 400 ms.
- **Model time included failed calls.**
  - Cause: a failed generation has no successful time, so its latency fell back to its whole span.
  - Fix: count only generations with status `ok`.
  - Guard: a test with a call that fails after 150 ms. It failed on the old query.
- **Smaller slips.**
  - An edit script stopped at a defensive step and silently didn't add a test. The test count gave it away, and it was rerun.
  - Git Bash rewrote `/` arguments into Windows paths in a browser script. Fixed with `MSYS_NO_PATHCONV=1`.

**Tests added.**
- Dataset: items 4–9 validate.
- NFC: composed and decomposed forms match, and missing accents fail.
- Seed (`test/seed.test.js`):
  - an export/import round trip gives the same rows, with categories;
  - the import is idempotent and never mixes with live experiments;
  - export refuses unknown or running experiments, and a malformed seed fails loudly;
  - the committed seed loads completely (every trace has one pass score, and a category exactly on a fail);
  - the dashboard numbers are the same after import;
  - an API error is left out of the pass rate, the averages and model time.

**Verify.**
1. `npm test` (135 tests).
2. Delete or rename your local database (or start with `DB_PATH=data/empty.db`), run `npm start`, and look for "Imported 2 saved experiment(s)" in the log.
3. The home page shows A 25/27 (93%) and B 26/26 (100%) with 1 API error not counted.
4. After you push, Render's fresh disk should show the same two experiments.

---

## Step 8: Compare view with the regression diff and a paired test

**What.** A `/compare` page puts two experiments side by side:
- the headline numbers;
- every item with each run linked to its trace;
- which items B fixed or broke against A (the regression diff);
- an exact paired test, and the result in plain words with its limits.

Done when two experiments are shown side by side.

**How.**
1. **Server.**
   - `getExperimentRuns` (`server/db.js`) lists every run of an experiment: item, type, repeat (read from the trace metadata with `json_extract`), score, category.
   - `server/compare.js` is pure functions with no SQL, so each piece is tested on its own:
     - `itemStats(runs)` groups runs by item and counts counted, passed and API-error runs.
     - `itemChange(a, b)` decides fixed / broken / same / no data by pass fraction. It compares `b.passed × a.counted` with `a.passed × b.counted`, so 2/3 and 4/6 are equal without rounding.
     - `signTest(fixed, broken)` is the exact two-sided p-value: `2 × P(X ≤ min)` for `X ~ Binomial(n, ½)`, capped at 1. It builds C(n, k) step by step instead of using factorials.
     - `describe(...)` writes the sentence: what changed, whether the split is evidence, and the limits.
     - `compareExperiments(a, b)` puts it together.
2. **Route.** `GET /api/compare?a=ID&b=ID` answers:
   - 400 for a missing or non-numeric id, or the same id twice;
   - 404 for an unknown experiment;
   - 400 for different datasets.

   It returns both experiments' headline rows (from `listExperiments`) plus the comparison.
3. **Page.** `client/src/ComparePage.jsx`:
   - Two dropdowns; A is the baseline. The choice is kept in the URL with `history.replaceState`, so a comparison can be shared. Without a choice it compares the two latest.
   - A headline table, the summary sentence, and the item table. Each run is a ✓ / ✗ / API mark linking to its trace.
   - It notes when the models differ.

**What the seeded runs show.** Compared with #1 (A), #2 (B) fixed 1 item (#4: 1/3 → 3/3) and broke none; 8 did not change, and #6 counts as 2/2 for B because its API-error run is not counted. Exact sign test p = 1.00: one changed item is no evidence either way.

**Why.**
- **Pass fraction per item (your choice a):**
  - It uses all repeats.
  - It needs no arbitrary pairing of "repeat 1 with repeat 1".
  - It handles API errors simply: the fraction is over counted runs only.
- **The sign test on items:** McNemar's test looks only at the pairs that changed: B better vs B worse. With items as pairs, that's a binomial test on fixed vs broken. "Exact" means no normal approximation, which matters with this few items.
- **Paired test in step 8 (your choice):**
  - `design.md` listed it under Tier 2 in the scope table but asked for it in step 8 and `CLAUDE.md`. The scope table is now fixed.
  - Without the test, "B fixed 1 item" would read like a win.
- **Same dataset required, models may differ (your choice):** items must match to pair them, and model-vs-model on one setup fits the model-agnostic direction.
- **The choice in the URL (your choice):** a comparison is a link you can share.
- **Pure functions in `compare.js`:** the statistics can be tested with hand-computed numbers, without a server.

**Alternatives.**
- **Pairing:**
  - (b) Majority per item (pass if 2 of 3). Classic McNemar, but 1/3 and 0/3 both count as a fail, and a 1–1 split after an API error needs a tie rule.
  - (c) Pair by repeat number (27 pairs). The p-value looks stronger than it is, because the runs of one item are not independent. On the seed it gives p = 0.5 instead of 1.0.
- **Paired test in Tier 2:** smaller step 8, but the plain-words result would have no test behind it.
- **Requiring the same model:** stricter, but rules out comparing models.
- **Checkboxes on the home table:** adds selection state to the home page.
- **A normal-approximation McNemar (chi-square):** wrong for small counts.

**Bugs.** No product bugs. One slip in the browser check: a `sed` rewrite of the page-reading script broke its JavaScript escaping, so every page read "NO TABLE". I rewrote the script by hand rather than trusting the edit.

**Tests added** (`test/compare.test.js`):
- Exact p-values against hand calculations: (5, 0) → 0.0625, (6, 0) → 0.03125, (8, 2) → 0.109375, (20, 5) → 0.004077; symmetric, and capped at 1.
- Pass-fraction rules: API errors and unscored runs are not counted; 2/3 equals 4/6; no data.
- The summary sentence in both cases, "not evidence" and "unlikely by chance".
- Route validation.
- The real seed: B fixed #4, broke nothing, #6 is 2/2 with 1 API error, p = 1.

**Verify.**
1. `npm test` (140 tests).
2. `npm run build`, restart the server, open `/compare` (it defaults to #1 vs #2).
3. Swap the dropdowns: the URL changes and the sentence says #1 "broke 1 item".
4. Open `/compare?a=1&b=1`: it shows "pick two different experiments".
5. Click a ✗ under #4 in the A column to open that failing trace.

---

## Step 9 (Tier 2), part 1: Wilson intervals

**Scope change first.**
- Tier 2 is limited to two pieces: Wilson intervals and seeded prompt versions. Setup C (the tool agent) is set aside; the schema already allows it, so it can come back without a migration.
- The order of the remaining work changed, because new seeded runs must all use the final dataset: Wilson intervals → dataset hardening → prompt versions with a new seed → UI touches → step 10 (README and release hardening).
- Work stays on `main` as the final version, and `v1` gets tagged at the end.

**What.** Every pass rate now shows a 95% range: `25 / 27 (93%, 77–98%)`. It appears on the home page, on the experiment page (overall and by task type), and in both columns of `/compare`. Tooltips explain it.

**How.**
- `wilson(passed, n)` in `client/src/format.js` gives the interval.
- `passRate()` formats the rate and its range, so all three pages got the range from one change.
- `WILSON_NOTE` is the shared tooltip text.

**How the Wilson interval works.** With pass rate p over n runs and z = 1.96 (95%):

```
center = (p + z²/2n) / (1 + z²/n)
margin = z · √( p(1−p)/n + z²/4n² ) / (1 + z²/n)
range  = center ± margin
```

- It pulls the center a little toward 50%, by more when n is small. That is why 26/26 gives 87–100% instead of a useless "100% ± 0".
- The simple "p ± 1.96·√(p(1−p)/n)" interval collapses to zero width at 0% and 100% and can go below 0 or above 1. Wilson does neither.

**Why.**
- **Standard Wilson over runs (your choice):** it's what the design asks for, and it's well known.
- **One formatting function:** the range can't be shown in one place and forgotten in another.

**Alternatives.**
- **An interval over items** (9 per experiment). More honest about the small dataset, but not a standard Wilson interval, because items have fractions, not pass/fail.
- **The normal ("Wald") interval.** Wrong at 0% and 100%, which is exactly where our results are.
- **A cluster-aware or bootstrap interval.** Correct for repeats, but much harder to explain.

**Limit.** The interval treats every run as independent. The 3 repeats of one item aren't, so the true range is wider. This is stated in the tooltips and in `design.md`.

**Bugs.**
- **Tiny floating-point error at the edges.**
  - Cause: for 0 passes, the low bound came out as `7e-18` instead of exactly 0, from rounding in `center − margin`. The page would still show 0%, but the number was wrong.
  - Fix: set the exact bounds at the edges (0 at no passes, 1 at all passed).
  - Guard: the edge test that caught it checks every k/n up to n = 40.

**Tests added** (`test/format.test.js`):
- hand-computed intervals (21/30 → 52.1–83.3%, the example in `design.md`; 25/27 → 76.6–97.9%; 5/10 symmetric);
- the edges (0/27, 26/26, 1/1, 0/0);
- every k/n up to 40 stays inside 0..1 and contains k/n;
- the formatted string.

**Seen on the seed.** A has 77–98% and B has 87–100%. The ranges overlap, which agrees with the sign test (p = 1): no evidence of a difference.

**Open suggestion, for the dataset step:**
- **B's `max_attempts`:** attempt 3 was never used in the seeded run (all 4 fixes came on attempt 2). It only costs a call when attempt 2 also fails. Keep 3 for the difficulty check on the harder items, then set it to 2 for the final seed if attempt 3 still never helps.
- **Repeats:** keep 3. Two would widen the ranges and leave each item's pass fraction only 0, ½ or 1.

---

## Step 9 (Tier 2), part 2: Dataset hardening

**What.**
- `datasets/v1.json` now has 12 items, 4 of each type. Items 2, 3, 5 and 9 were replaced and items 10, 11 and 12 added; items 1, 4, 6, 7 and 8 stay, with more test cases.
- New and replaced items:
  - **2, scheduler (bug fixing, 4 files, 4 bugs):** month-end overflow in `addMonths`, a function that changes its input, monthly dates that drift, Saturday moved +1 day instead of +2.
  - **3, purchase-order email thread (extraction):** order lines amended later in the thread, a total to work out, a delivery date.
  - **5, `parseCsv` (code writing):** `;` separator, quoted fields, `""`, `\r\n` only, errors that start with "bad quote".
  - **9, shift roster (extraction):** swaps, a partial cover, a cancelled swap; shifts and hours per person.
  - **10, `evaluate` (code writing):** `^` groups from the right, `-2^2` is −4, a syntax error wins over division by zero.
  - **11, paginated feed (bug fixing, 3 files):** no id tie-break, a cursor split on every `|`, an array sorted in place, `next` not null when the last page is exactly full.
  - **12, flight itinerary (extraction):** local times across time zones and overnight; minutes per flight and in total.
- Every code item has a table test: 40 to 50 extra cases for code writing, 25 to 30 for bug fixing.
- New `test/mutants.test.js`: 32 plausible wrong solutions must each fail.

**How.**
- **Writing the items.** A scratch generator wrote the items into `datasets/v1.json`. It ran the reference solution on random inputs and stored the expected results as a table test inside the item. The committed file is the whole truth; nothing is generated when tests run.
- **The mutants test.** Each mutant is one row: an item id, a file, and either a find/replace on the reference or "use the starter file". For bug-fixing items, putting back one starter file brings back one planted bug, so each bug is checked on its own. For files with two bugs (cache, pages), a find/replace brings back one at a time.
  - The find text must occur exactly once, so a typo can't turn a mutant into the reference.
  - The mutant must not be a `syntax_error`, so it fails for the right reason.
- **The difficulty check.** A and B, 1 repeat each, about 36–38 model calls, on a separate database (`data/difficulty-run.db`).

**Results of the difficulty check (raw, 1 repeat).**
- A: 7 / 12 (58%, 32–81%).
- B: 8 / 11 counted runs (73%, 43–90%), plus 1 API error (HTTP 503 on item 5).
- Most failures are real model mistakes:
  - item 1 started at the wrong run;
  - item 2 had an infinite loop (timeout), then imports it had broken (`addMonths is not defined`);
  - item 4 did not join later words to a cut word;
  - item 9 had wrong hours;
  - item 10 got `-2^2` wrong, then rewrote its own parser and broke it.
- Attempt 3 mattered: items 4 and 9 passed only on attempt 3, and item 11 passed on attempt 2.
- Item 10 passed in A and failed in B. With 1 repeat that is chance, not B being worse.

**Why.**
- **Edit in place (your choice).** One dataset, no versions to explain. It is safe only because the old seed is replaced before release.
- **Replace the 4 easiest items and add 3 (your choice).** The old items ran at 93% (A) and 100% (B), so B had nothing to improve.
- **No difficulty target (your choice).** The check was used only to find flaws in the items, never to make an item harder or easier because the model passed or failed it. The results are raw.
- **Keep 3 attempts (your choice, now backed by data).** The earlier suggestion was to drop to 2 if attempt 3 never helped. In the check it did help twice.
- **Table tests stored in the item:** a reader sees exactly what is checked, and a test run can't differ from what was validated.
- **Mutants:** the existing validation only showed that the starter fails. It didn't show that each specific mistake is caught.

**Alternatives.**
- **A `v2` dataset next to `v1`.** It keeps history, but the compare page would need two datasets explained, and old experiments still couldn't be compared with new ones.
- **Generating the table tests at test time from a seed.** Smaller file, but the item would no longer show what it checks.
- **Mutation testing with a tool (for example Stryker).** Thorough, but it adds a dependency, and its random mutants are less meaningful than the mistakes a model actually makes.

**Bugs.**
- **Item 12's prompt was ambiguous (an item flaw found by the difficulty check).**
  - Cause: the prompt said to work out each flight's minutes "from the local times and the UTC offsets", but for `total_minutes` it only said "the time from the first departure to the last arrival". The model subtracted local clock times (1150) instead of the real elapsed time (1450), a fair reading of the words.
  - Fix: `total_minutes` is now "the real time that passes … (layover included) … also worked out from the local times and the UTC offsets".
  - Guard: the rule "every rule a test depends on is stated in the prompt" was already in place; it was checked by hand and missed this case. Each failure in the check was read against the prompt, and this was the only flaw.
- **Five tests broke when the items changed** (feedback, `/api/llm`, the retry loop, an extraction checker test).
  - Cause: they used scripted answers for the old items 2 and 3 (timetable, room booking). `seedItems: [1, 2, 3]` pins the item ids, not their content, and editing in place changed the content behind those ids.
  - Fix: the scripted answers now use the new items 2 and 3, and the checker test uses item 8. CLAUDE.md now says to update them if items 1 to 3 change.
- **The generator is not safe to run twice.** It edits the file it is given, so a second run duplicated a prompt line, a test and item 10. Caught by the diff size; reverted, and the item 12 sentence was patched directly.

**Limits.**
- Old experiments on items 2, 3, 5 and 9 would show their traces next to the new prompts; this is why the old seed must be replaced before pushing.
- The items were checked against one model, so pass rates from another model are not comparable.
- 12 items is still a small dataset: the comparison shows the method more than it proves a difference.

**How to check.**
1. `npm test`: every item validates, and all 32 mutants fail.
2. Open `test/mutants.test.js` and change one mutant's replacement so it matches the reference. That test then fails with "the tests pass on this mutant".

---

## Step 9 (Tier 2), part 3: Prompt versions and the new seed

**What.**
- A second prompt version, **v2 "self-check"**: v1 plus one sentence, "Before you answer, go through the task's rules one by one and check your answer against each of them."
- A new setup, **A2: single shot**, that uses it.
- `GET /api/prompts` lists the prompt versions.
- Each experiment's prompt is shown:
  - on the home page (new Prompt column);
  - on the experiment page (name, version and the full template, in a fold-out);
  - on `/compare` (a Prompt row, the version in the dropdowns, and "The two experiments used different prompts" when they differ).
- A new seed: #1 A (v1), #2 B (v1) and #3 A2 (v2), all on the 12 hardened items with 3 repeats. It replaces the step 7 seed.

**How.**
- No schema change. A setup is already a strategy plus a prompt, so a new prompt version is a new `prompts` row plus a new `setups` row. `listExperiments` and the experiment route join setups to prompts.
- `promptLabel()` in `format.js` formats "default v2 (self-check)" the same way on all three pages.
- **Seeding:**
  1. Start a server on an empty `data/seed-run.db`, with `seed/experiments.json` moved aside only during startup, so the old seed isn't imported and the new runs get ids 1–3. (The old database is kept as `data/seed-run-old.db`.)
  2. Run A, B and A2 one after another from `/run` in a headless browser.
  3. Export with `npm run export-seed -- --db data/seed-run.db 1 2 3`.
  4. Check that the seed contains neither the API key nor the ingest secret.

**Results (12 items, 3 repeats, `gemini-3.5-flash-lite`).**

| | Pass rate (95% range) | API errors | Tokens / run | Tokens / solved | Model time / run |
|---|---|---|---|---|---|
| #1 A, prompt v1 | 18 / 33 (55%, 38–70%) | 3 | 1395 | 2558 | 5.1 s |
| #2 B, prompt v1 | 24 / 33 (73%, 56–85%) | 3 | 3637 | 5001 | 8.4 s |
| #3 A2, prompt v2 | 19 / 36 (53%, 37–68%) | 0 | 2122 | 4021 | 8.5 s |

- **B against A:** B fixed 5 items (1, 2, 4, 9, 11) and broke none, p = 0.06. That is suggestive but not significant: with 12 items, even 5 against 0 is not enough.
- **v2 against v1 (both single shot):** v2 fixed item 1 and broke item 9, p = 1. There is no evidence the self-check sentence helps, and it cost about 50% more tokens and more model time. The model writes more, but doesn't catch more.
- **Never solved by any setup:**
  - item 10: `-2^2` and the syntax-error-first rule;
  - item 12: the model computes each flight's minutes from the UTC offsets, but then gives the local-clock total, 1150 instead of 1450.

  Both were checked against their prompts: the rules are stated, so these are model mistakes.

**Why.**
- **v2 differs by one sentence (your choice 1a):** any difference comes from that sentence alone.
- **Only setup A uses v2 (2a):** one call per item, so the retry loop doesn't mix with the prompt effect.
- **The prompt text on the experiment page (3a):** a reader can see exactly what the model was told.
- **Never edit a used prompt or setup:** an experiment's prompt is read through its setup, so an edit would silently rewrite history. A new version gets new ids.

**Alternatives.**
- **An `experiments.prompt_id` column,** so any setup could be combined with any prompt at run time. More flexible, but it needs a migration and a second dropdown, and it adds combinations nobody runs.
- **A minimal prompt ("Solve the task.") as v2.** It would test whether framing matters at all, not whether a plausible fix helps.
- **Running B with v2 too.** That would need 36–108 more calls, and it would mix two effects.

**Bugs and gaps found.**
- **The seed test passed on a stale seed.**
  - Cause: it checked only that every trace pointed to an existing item id. After the dataset was edited in place, the old seed still passed, although its traces ran on old texts and didn't cover items 10–12.
  - Fix: the test now checks that every experiment covers every item, and that each trace's input equals the item's current text.
  - Guard: confirmed it fails on the old seed ("experiment 1 does not cover every item").
- **The browser run script could start the next run too early.** It stopped waiting after 40 minutes. A worst-case B run (108 calls) could take longer, and the next run would then share the rate limit with it. The wait was raised to 90 minutes before B started. This was a scratch script, not project code.
- **An outdated compare test.** It asserted the old seed's numbers ("B fixed item 4"). It now asserts the new seed: 5 fixed, 0 broken, p = 0.0625, API errors left out on item 5, and the A vs A2 comparison.

**Limits.**
- 12 items: the sign test can't call even a 5–0 split significant.
- One model, one run of each setup; repeats aren't independent.
- v2 was tried in only one setup.

**How to check.**
1. `npm test`.
2. `npm run build`, then start the server on a fresh database (`DB_PATH=data/fresh.db npm start`).
3. On the home page there are 3 experiments with a Prompt column.
4. `/experiments/3`: open "Prompt default v2 (self-check)" to see the template.
5. `/compare?a=1&b=3`: the Prompt row, the "different prompts" note and "fixed 1 item and broke 1 item".
6. `/compare?a=1&b=2`: "fixed 5 items and broke 0 items … p = 0.06".

---

## Step 9 (Tier 2), part 4: UI touches

**What.**
- **Nav bar on every page:** Experiments · Run · Compare · Limitations & future · Sandbox checks. The current section is underlined.
- **Run page:**
  - before a run: the expected time ("about 8–11 min" for A, "about 8–32 min" for B) and a "keep this tab open" note;
  - during a run: elapsed time and time left;
  - rate-limit waits shown as they happen ("waiting 45 s before trying again (1 of 3)");
  - a stopped run explained in plain words.
- **Rate limits:** a rate-limited item run no longer stops the whole run. The runner waits 60 s and runs the item again, up to 3 times. The daily cap still stops at once.
- **Home page:**
  - a short intro;
  - a "Key results" box: "Does a retry loop help?" (A vs B) and "Does the self-check prompt help?" (A vs A2), each with its plain-words result and a link to `/compare`;
  - a hint while loading that the free server can take a minute to wake up.
- **Trace page:** "← Experiment #N" at the top, and the result ("Failed: timeout · killed after 2000 ms") before the details.
- **Layout:** a wider page, numbers right-aligned, tables that scroll sideways on a phone.
- **`/about`:** a short version of `future.md`. `future.md` itself now has the measured run times.

**How.**
- `client/src/runner/runTime.js` holds:
  - `estimateRunMs()`: runs × calls per run × (interval + 1 to 5 s);
  - `remainingMs()`: runs left × the average time per finished run;
  - `formatDuration()`, `formatRange()`;
  - `explainStop()`.
- **The rate-limit retry is in `runExperiment`, not in `runItem`.** The rate-limited trace closes as `api_error` first. Then the wait happens between traces, and a new trace runs the same item and repeat. The wait is never inside an observation, so it never counts as latency.
- `client/src/keyResults.js` picks, for each key comparison, the newest *finished* experiment of each setup on one dataset.
- `Loading.jsx` adds the cold-start hint after 3 s. It is used by every page.

**Why.**
- **Wait and retry, not stop (your choice B a).** A per-minute limit clears by itself; stopping threw away a long run.
- **A range, not one number (A a).** For B the time depends on how many items need retries. The live "time left" narrows it as the run goes.
- **Key results picked by setup.** Setup ids never change meaning (prompts and setups are never edited once used), so the links survive a new seed. Experiment ids would not.
- **A short page, not the raw `future.md`.** Visitors need the limits in one screen; developers have the full file.

**Alternatives.**
- **Retry the model call inside the generation.** Simpler, but the wait would sit inside the observation and count as model latency, which breaks a rule we set in step 5.
- **Render `future.md` as Markdown in the page.** One source of truth, but it needs a Markdown library (a new dependency), and the developer version is too long for visitors.
- **A fixed estimate ("about 10 minutes").** Wrong for B by up to three times.

**Bugs and checks.**
- **The estimate was checked against the measured seed runs:** A 577 s and A2 565 s fall inside 8–11 min, and B 857 s inside 8–32 min. It is a test.
- **A stale scripted answer in `test/runner.test.js`.** It still matched the old item 2 (`nextDeparture`) and only passed by accident, because the fallback answer was also unreadable. It now matches the new item 2.

**Tests added.**
- `test/runner.test.js`:
  - a rate-limited item waits twice (60 s each) and then passes, with the run finished;
  - a rate limit that never clears stops after 3 waits, with the experiment `stopped`;
  - the daily cap stops with no wait.
- `test/runTime.test.js`: the estimates against the seed runs, time left, duration formats, the stop explanations (including the time until 00:00 UTC), and the key-comparison picker (newest finished run, same dataset, missing sides left out).

**How to check.**
1. `npm test`.
2. `npm run build`, then start the server on a fresh database.
3. Home: the nav, the intro, and "Key results" with two sentences.
4. `/run`: switching to B changes the expected time to "about 8–32 min".
5. Open any failing run from an experiment: the trace starts with "← Experiment #N" and the failure.
6. `/about`: the limitations and next steps.
7. Narrow the window: the nav wraps and the tables scroll sideways.

---

## Step 10: README and release hardening

**What.**
- `README.md`, written for someone opening the repo for the first time:
  - what it is: a learning miniature inspired by Langfuse;
  - the live demo link;
  - the results and their limits (threats to validity);
  - how it works, with an architecture sketch;
  - quick start, scripts and running an experiment;
  - deploying to Render;
  - the API;
  - security notes, including that traces store prompts and outputs;
  - project layout.
- `LICENSE`: MIT (your choice). `package.json`: version 1.0.0 and `"license": "MIT"`.
- `.env.example` lists the optional `PORT` and `DB_PATH` too.
- Two release flaws found by the fresh-clone check and fixed (see Bugs).

**How the release was checked.**
1. **Secret scan (your choice: a one-time scan).** Every file version reachable from any ref (48 commits, 228 distinct versions) was compared with the real `GEMINI_API_KEY` and `INGEST_SECRET` from `.env`, and searched for API-key and private-key patterns. The real values were compared inside the script, never printed. Result: no secrets, and `.env` was never committed.
2. **Dependencies:** `npm audit` found 0 vulnerabilities.
3. **Fresh clone,** following only the README:
   - `git clone`, `npm ci`, `cp .env.example .env`;
   - set `INGEST_SECRET`, leave the key empty;
   - `npm test` (all pass), `npm run build`, `npm start`.
   - The seed loaded (#1–#3), every page rendered with no browser errors, and `/api/llm` answered 503 "model is not configured".
4. **Live site:** https://llm-workbench.onrender.com/ serves the new seed and `/about`.

**Why.**
- **README short, design.md for details:** a first-time reader needs the result, the limits and how to run it; the decisions stay in design.md.
- **One-time scan, not a script (your choice 1a):** it meets "no secrets in the history" without new code to maintain.
- **MIT (2a):** others can reuse the code with credit.
- **No git tag (your choice at push time):** the release is marked by version 1.0.0 in `package.json` instead.

**Alternatives.**
- **gitleaks:** more thorough pattern rules, but an extra tool outside npm.
- **A `check-secrets` npm script:** repeatable, but more code for a one-person project.

**Bugs found by the fresh-clone check.**
- **An unedited `.env.example` ran with a public secret.**
  - Cause: the placeholder `INGEST_SECRET` was 33 characters, so it passed the "at least 32" check. A server started from an unedited copy would sign ingest tokens with a secret anyone can read in the repo. The placeholder `GEMINI_API_KEY` also made the server think it had a key.
  - Fix: both are empty in `.env.example`. The server now refuses to start until `INGEST_SECRET` is set, and treats the key as absent.
  - Guard: `test/config.test.js` requires both to be empty. It fails on the old file.
- **A server without a key wasted a whole run.**
  - Cause: `/api/llm` answered 503 with no error kind, so the runner treated it as a one-off provider failure and went on through all 36 runs at the 13 s pace, about 8 minutes of API errors.
  - Fix: the route returns kind `not_configured`, the runner stops on it, and `/run` says the server has no model key.
  - Guard: a runner test (one trace, then stopped) that fails on the old code, and the route test checks the kind.

**How to check.**
1. Clone the repo into a new folder and follow the README's "Run it locally" section exactly. Without editing `.env` the server refuses to start; with `INGEST_SECRET` set, everything works and the seeded results show.
2. On that server, press Run on `/run`: it stops at once and explains that the server has no model key.

---

## After step 10: prompt display and tidier stats

**What.**
- **Experiment page:**
  - a "System prompt" panel, open by default, with Code writing / Bug fixing / Extraction buttons;
  - it shows exactly what the model received as the system prompt for that task type;
  - for v2, the self-check sentence is highlighted as new since v1.
- **Compare page:** when the two experiments used different prompts, both system prompts are shown side by side with one shared type switch. Lines only in B are green, lines only in A red.
- **Stats:** three tiles (pass rate with its 95% range, counted runs, API errors), plus two small tables (by task type, by failure). The compare page shows the tiles for A and B side by side; the pass-rate and API-error rows left its table.

**How.**
- `buildSystemPrompt(template, type)` in `answerFormat.js` is the only place the system prompt is put together. The server's `/api/llm` and both pages call it, so a page cannot show a different prompt from the one the model got.
- `markChangedLines()` in `format.js` marks lines missing from the other version (a line-level comparison; enough for prompts that add or remove whole sentences).
- Compare finds each template through the new `prompt_id` in the experiment list; the experiment page compares with the previous version of the same prompt name.
- `Stats.jsx` (tiles, two tables) and `PromptView.jsx` (type switch, prompt, panel) are shared by both pages.

**Why.** The prompt is the whole point of A against A2, so it should be visible, not folded away. Tiles make the headline numbers easy to scan.

**Alternatives.**
- **A separate `/prompts` page:** one more place to go.
- **A word-level diff:** more precise, but needs more code than whole-sentence changes call for.

**Tests added.**
- For every setup (so both prompt versions) and every task type, the system prompt the server sent equals `buildSystemPrompt()`.
- The diff marks only the self-check sentence as new in v2, and nothing as new in v1.
- The experiment list includes `prompt_id`.

**Checked in a browser:**
- both pages at desktop width;
- the experiment page at phone width (tiles wrap, tables stack);
- clicking the type buttons on both pages changes the shown prompt, with no errors.

**Model badge on the home page (same session).**
- **What:** a badge under the intro, "MODEL `gemini-3.5-flash-lite` · New runs use this model, and all results below come from it."
- **How:** `/api/health` now also returns `model` (the server's `GEMINI_MODEL`, never the key, or null without a key). `modelBadge()` in `format.js` picks the wording:
  - same model as the results;
  - different model ("the results below come from …");
  - no key ("Model calls are disabled on this server").
- **Why from the server, not from the experiments (your choice a):** after a model switch the badge still tells the truth about new runs.
- **Tests:** the health field with and without a model; all wording cases.
- **Checked in a browser:** with the key, and on a server without one.
