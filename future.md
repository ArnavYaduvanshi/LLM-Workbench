# LLM Workbench: Future Work

Aspirations, not promises. `design.md` describes what v1 is; this file lists what could come next, how it might be built, and what limits v1 today.

## Where v1 stands

Tracing client and ingest API, trace tree viewer, 12 validated JavaScript items, setups A (single shot), B (retry loop) and A2 (self-check prompt), a compare view with a regression diff, sign test and Wilson intervals, and a seeded demo on Render's free plan. B fixed 5 items and broke none (p = 0.06: suggestive, not significant).

## Aspirations

### 1. Use your own model without handing over your key

Pasting an API key into a shared web app asks visitors to trust the server, so v1 will not have a key field. Langfuse points to a better pattern: in the usual setup the app calls the model with its own key, and the SDK sends only traces, with a separate project key pair. Its server can store provider keys encrypted, but only when you run that server yourself (self-hosting).

How Workbench could follow that:
- **Run it yourself.** Clone the repo (or use a one-click Render blueprint), put the key in your own `.env`, and run `npm start`. The key never leaves your machine or your own host.
- **Provider settings in `.env`, not in the UI.** `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL` and `LLM_RPM` select an adapter. Add an OpenAI-compatible adapter next to the Gemini one; it also covers local models.
- **Trace-only mode.** Publish the tracing client as a small package. Someone's own app or agent calls its own model with its own key and sends only traces (with an experiment token) to a Workbench instance. The model key never reaches Workbench.

Notes: traces still contain prompts and outputs, so the README should say so. Effort: M.

### 2. Add your own test item

A form for a prompt, starter files, tests and a reference solution (or, for extraction, text plus one rule per field).
- Validate in the browser Worker: the starter must fail and the reference must pass, as `npm test` does for v1 items. Optionally require that a few pasted wrong solutions fail.
- Store items in a separate `custom` dataset with new ids (editing `v1` in place would change old results). Allow JSON export and import.
- Run custom items only on a self-hosted instance or in trace-only mode, so the shared demo key cannot be used as a free chatbot.

Effort: M.

### 3. Faster, capped live runs

- A "quick demo" preset (2 or 3 items, 1 repeat, setups A and B) with a time estimate, progress bar and cancel button.
- Replace the fixed 13 s wait with a pacer driven by `LLM_RPM`, so a faster key can run items in parallel.
- Mark a run `incomplete` if the tab closes, and let a later session resume it.

Effort: S to M.

### 4. Tool agent (setup C)

Answers the original research question: does an agent that can read, edit and test files beat a retry loop? The schema already has `tool` observations and the `step_limit` category. Add a `tool_agent` strategy with `read_file`, `write_file` and `run_tests`, and a step limit of 6. Effort: M to L.

### 5. A bigger dataset and more models

30 or more items (as a new dataset version with new ids) and the same items on several models. With 12 items even a 5 to 0 split gives p = 0.06, so more items improve the conclusions more than more repeats do. Effort: M.

### Later

Postgres and a server-side sandbox (so runs no longer need an open tab), accounts, human thumbs on traces, an LLM-as-judge evaluator, a CI gate (GitHub Action), a prompt edit UI with labels, and Langfuse-style scoped keys that expire and can be revoked.

## Limitations

**Run time**
- The three seed runs took about 34 minutes in all: A 10 min, B 14 min and A2 9.5 min (12 items, 3 repeats). The /run page estimates 8 to 11 minutes for A and 8 to 32 minutes for B, the high end being every item using all 3 attempts.
- Causes: a fixed 13 s wait between calls (set for a free tier of 5 calls a minute), up to 3 attempts in B, 3 repeats, slow "thinking" calls, and retries after 503 errors.
- The browser orchestrates runs, so the tab must stay open. Live runs must therefore stay small; the seeded results are the main demo. `npm test` does not call the model.

**Hosting**
- Render's free disk is wiped on restart: live traces and daily counters are lost, and the seed restores only the demo data.
- The service sleeps after about 15 minutes idle; the first request can take 30 to 60 seconds.
- The free model key is shared and quota-limited, and provider outages (HTTP 503) happen; such runs are reported separately as `api_error`.

**Safety**
- No accounts, so anyone can create an experiment and get an ingest token. Caps limit the damage but do not prevent abuse.
- The sandbox is best effort: no network (CSP), a 2 s kill, but not a container. Memory use is not covered, grader and tested code share one realm, and the CSP was verified only in Chromium.

**Results**
- 12 items, one model, hand-written JavaScript tasks: the comparison shows the method more than it proves a difference.
- Items were checked against one model, so pass rates from another model are not comparable.
- The 3 repeats of an item are not independent, so the real intervals are wider than shown.
- Editing a dataset item in place also changes it for old experiments; use a new id when the meaning changes.
