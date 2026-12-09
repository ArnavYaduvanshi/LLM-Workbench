import { useEffect, useState } from 'react';
import TraceView from './TraceView.jsx';

// No router library: the only routes so far are "/" and "/traces/:id".
export default function App() {
  const traceMatch = window.location.pathname.match(/^\/traces\/([^/]+)\/?$/);
  return (
    <main>
      <h1>
        <a href="/">LLM Workbench</a>
      </h1>
      {traceMatch ? <TraceView id={decodeURIComponent(traceMatch[1])} /> : <Home />}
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

  return <p>Status: {health}</p>;
}
