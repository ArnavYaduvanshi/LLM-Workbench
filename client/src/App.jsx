import { useEffect, useState } from 'react';

export default function App() {
  const [health, setHealth] = useState('checking...');

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setHealth(data.ok ? 'API and database OK' : 'API up, database not OK'))
      .catch(() => setHealth('API unreachable'));
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem' }}>
      <h1>LLM Workbench</h1>
      <p>Status: {health}</p>
    </main>
  );
}
