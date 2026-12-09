import { useEffect, useState } from 'react';
import TraceView from './TraceView.jsx';
import SandboxPage from './SandboxPage.jsx';

// No router library: the routes so far are "/", "/traces/:id" and "/sandbox".
export default function App() {
  const traceMatch = window.location.pathname.match(/^\/traces\/([^/]+)\/?$/);
  return (
    <main>
      <h1>
        <a href="/">LLM Workbench</a>
      </h1>
      {traceMatch ? (
        <TraceView id={decodeURIComponent(traceMatch[1])} />
      ) : window.location.pathname.replace(/\/$/, '') === '/sandbox' ? (
        <SandboxPage />
      ) : (
        <Home />
      )}
    </main>
  );
}

function Home() {
  const [health, setHealth] = useState('checking...');

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setHealth(data.ok ? 'API and database OK' : 'API up, database not OK'))
      .catch(() => setHealth('API unreachable'));
  }, []);

  return (
    <>
      <p>Status: {health}</p>
      <p>
        <a href="/sandbox">Sandbox checks</a>: validate the dataset items and probe the sandbox in this browser.
      </p>
    </>
  );
}
