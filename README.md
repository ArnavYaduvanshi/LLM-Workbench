# LLM Workbench

A small platform for tracing and evaluating LLM setups, inspired by [Langfuse](https://langfuse.com). It runs a model over a dataset of validated coding and extraction tasks, tests the answers in a browser sandbox, records every step as a trace, and compares experiments item by item with a paired test.

It is a learning miniature, not a replacement for Langfuse: one model, 12 tasks, SQLite, and a free host.

**Live demo:** https://llm-workbench.onrender.com/. The free server sleeps when idle, so the first page can take up to a minute.

## Results

The seeded experiments use `gemini-3.5-flash-lite` on the 12 items, with 3 repeats per item.

| Experiment | Setup | Pass rate (95% range) | Tokens / run | Model time / run |
|---|---|---|---|---|
| #1 | A: single shot, prompt v1 | 18 / 33 (55%, 38–70%) | 1395 | 5.1 s |
| #2 | B: retry loop (up to 3 attempts with test feedback), prompt v1 | 24 / 33 (73%, 56–85%) | 3637 | 8.4 s |
| #3 | A2: single shot, prompt v2 ("self-check") | 19 / 36 (53%, 37–68%) | 2122 | 8.5 s |

Runs that failed with a provider error (3 in A, 3 in B) are reported separately and not counted.

- **Does a retry loop help?** B fixed 5 items and broke none compared with A. That points in B's favour, but it is not significant: with 12 items, an exact sign test gives p = 0.06.
- **Does a self-check sentence in the prompt help?** No sign of it. v2 fixed 1 item and broke 1 (p = 1), and it used about 50% more tokens.
- **Two items were never solved by any setup.** The model computes each flight's minutes right but gives the wrong total journey time (item 12). It also misreads `-2^2` (item 10).

**Limits.** These results show the method more than they prove a difference:
- only 12 hand-written JavaScript and extraction tasks;
- one model;
- possible memorization of similar tasks;
- nondeterministic outputs;
- the items were checked against this same model before the final runs.

The 95% ranges treat the 3 repeats of an item as independent, which they are not, so the true ranges are wider. See [Limitations & future](https://llm-workbench.onrender.com/about) and [future.md](future.md).

## How it works

```
Browser (React)                                Server (Express + SQLite)
  /run: runner ── model call ───────────────▶  POST /api/llm ──▶ Gemini (key stays on the server)
     │   ▲                                       (builds the prompt, daily cap, retries)
     │   └ answer
     ├─ tests the answer in a Web Worker sandbox
     └─ tracing client ── batched events ────▶  POST /api/ingest (token per experiment)
  dashboard pages ◀── read ──────────────────  /api/experiments, /api/traces, /api/compare
```

- **Traces.** Each item run is a trace. Each model turn is a generation (`attempt N`), and the test run that graded it is nested under it as an evaluator. The trace ends with one `pass` score and a failure category: `syntax_error`, `runtime_error`, `wrong_output`, `timeout`, `bad_format` or `api_error`.
- **The tracing client** queues events, sends them in batches, retries with backoff, caps its queue and never throws into the caller. Ingest is idempotent by id and limited to the token's experiment.
- **Sandbox.** Generated code runs in a fresh Web Worker for each run:
  - network APIs are removed, and a CSP blocks loading anything;
  - the Worker is killed after 2 s;
  - this is best effort, not a container.
- **Dataset.** `datasets/v1.json` holds 12 items: 4 code-writing, 4 bug-fixing and 4 extraction.
  - `npm test` accepts an item only if its starter fails its tests and its reference solution passes them.
  - 32 plausible wrong solutions (mutants) must each fail, so each planted bug is caught on its own.
  - Every rule a test checks is stated in the item's prompt.
- **Setups** share one item lifecycle:
  - A makes one attempt.
  - B retries up to 3 times, with feedback that names the failing tests but never reveals expected values.
  - A2 is A with prompt v2.
  - Prompts and setups are versioned and never edited once used.
- **Comparison.** Two experiments on the same dataset are compared item by item: each item's pass fraction is marked fixed, broken or the same. An exact sign test on fixed vs broken items (McNemar's test on items) decides whether the difference is significant. The result is described in plain words with its limits.

The full design, the decisions and the known limitations are in [design.md](design.md). How each step was built and why is in [Notes.md](Notes.md).

## Run it locally

You need Node 22. Model calls also need a Gemini API key, but everything else works without one.

```sh
git clone https://github.com/ArnavYaduvanshi/LLM-Workbench.git
cd LLM-Workbench
npm ci
cp .env.example .env
```

Edit `.env`:
- **`INGEST_SECRET`** is required: at least 32 random characters. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
- **`GEMINI_API_KEY`** is optional. Without it, the dashboard and the seeded results work, but `/run` cannot call the model.

Then:

```sh
npm test               # dataset validation, sandbox, ingest, runner, comparison; no model calls
npm run build          # build the React app into dist/
npm start              # http://localhost:3000
```

For development, `npm run dev` runs the server with auto-restart, plus Vite on http://localhost:5173.

On first start, the server imports the dataset, the prompts and setups, and the seeded experiments (`seed/experiments.json`) into `data/workbench.db`.

| Script | What it does |
|---|---|
| `npm run hello` | One test call to the model, to check the key |
| `npm run demo-trace` | Sends a small example trace to a running server |
| `npm run export-seed -- --db <path> <ids>` | Writes the given experiments to `seed/experiments.json` |

### Running an experiment

Open `/run`, pick a setup and the number of repeats, and press Run. Keep the tab open, because the runner works in your browser.

- **Time:** calls are spaced 13 s apart for the free tier, so a full run takes about 8–11 minutes for A and 8–32 minutes for B. The page shows the estimate and the time left.
- **Rate limits:** a rate-limited item waits a minute and runs again, up to 3 times.
- **Daily limit:** at the server's daily model-call limit (`DAILY_CAP`), the run stops and the page says when the limit resets.

## Deploy

`render.yaml` describes one free Render web service that builds the React app and serves it from Express.
- Render generates `INGEST_SECRET`.
- You enter `GEMINI_API_KEY` in the Render dashboard.
- The free disk is wiped on every restart. The seed brings back the demo results, but live runs are lost.

Vercel was not used, because serverless functions cannot share or keep a SQLite file.

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Server and database check |
| `GET /api/datasets`, `GET /api/datasets/:id` | Datasets and their items |
| `GET /api/prompts`, `GET /api/setups` | Prompt versions; setups with their prompt |
| `POST /api/experiments` | Create an experiment; returns a 90-minute ingest token (daily cap) |
| `GET /api/experiments`, `GET /api/experiments/:id` | Experiments with headline numbers; one experiment with its runs |
| `POST /api/llm` | Model call for one item (token required; the server builds the prompt) |
| `POST /api/ingest` | Batched trace, observation and score events (token required, at most 100 per batch) |
| `GET /api/traces/:id` | One trace with its observation tree and scores |
| `GET /api/compare?a=ID&b=ID` | Item-by-item comparison with the sign test |

## Security notes

- **Secrets** live only in environment variables, and `.env` is never committed. The full git history was scanned for keys before the 1.0.0 release.
- **The model key stays on the server.** `/api/llm` accepts only known items, builds the prompt itself, caps message size and enforces a daily call limit, so it cannot be used as a free chatbot.
- **Ingest** needs a short-lived token tied to one experiment, and caps batch size and text length.
- **Traces store prompts and model outputs,** and anyone with the demo link can read them. Do not put private data into a deployed instance.
- **Open demo:** there are no accounts, so anyone can start an experiment. Daily caps limit the damage but do not prevent abuse.

## Project layout

```
client/src/            React pages, the runner (runner/), the sandbox (sandbox/), the tracing client (tracing/)
server/                Express app, all SQL (db.js), the Gemini adapter, seed and dataset imports, comparison
datasets/v1.json       The 12 items with tests and reference solutions
seed/                  Prompts and setups, and the saved experiments with their traces
test/                  node:test suites (npm test)
design.md              Design, decisions and known limitations
Notes.md               Build notes for every step
future.md              Limitations and possible next steps
```

## License

[MIT](LICENSE)
