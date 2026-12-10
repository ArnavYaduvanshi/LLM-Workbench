// Limitations and possible next steps, in short. The full version is future.md in the repository.
export default function AboutPage() {
  return (
    <section className="prose">
      <h2>Limitations and future</h2>

      <h3>Limitations</h3>
      <ul>
        <li><strong>Slow live runs.</strong> Calls are spaced 13 s apart (the free tier's rate limit), and setup B can try 3 times, so a full run takes about 10 to 30 minutes. Keep the tab open: the run happens in your browser.</li>
        <li><strong>Free hosting.</strong> The server sleeps after about 15 minutes idle, so the first page can take a minute. A restart wipes live runs; the saved demo results stay.</li>
        <li><strong>Shared, limited model quota.</strong> Runs may stop at the daily limit. Provider outages show as API errors and are not counted in results.</li>
        <li><strong>Small evidence.</strong> 12 hand-written JavaScript tasks and one model: the results show the method more than they prove a difference.</li>
        <li><strong>Best-effort sandbox.</strong> Generated code runs with no network and a 2 s limit, but not in a container.</li>
        <li><strong>Open demo.</strong> There are no accounts; daily limits reduce abuse but do not prevent it.</li>
      </ul>

      <h3>What could come next</h3>
      <ol>
        <li><strong>Your own model, safely.</strong> Run Workbench yourself with your key in <code>.env</code>, or send only traces from your own app, so your key never reaches a shared server.</li>
        <li><strong>Your own test items.</strong> Add a task in the browser; it is accepted only if its starter fails and its reference solution passes.</li>
        <li><strong>Faster live runs.</strong> A quick-demo preset, pacing from the provider's real limit, and resuming a run after the tab was closed.</li>
        <li><strong>A tool-using agent (setup C).</strong> Does an agent that can read, edit and test files beat a retry loop?</li>
        <li><strong>More items and models.</strong> 30 or more items, so comparisons can reach significance.</li>
      </ol>
      <p className="meta">
        Later: Postgres and a server-side sandbox, accounts, human feedback on traces, an LLM-as-judge evaluator, a CI gate.
        Full details are in <code>future.md</code> in the repository.
      </p>
    </section>
  );
}
