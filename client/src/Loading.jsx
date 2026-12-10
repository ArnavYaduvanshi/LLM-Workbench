import { useEffect, useState } from 'react';

// "Loading…", plus a hint after a few seconds: the free server sleeps when idle and can take
// up to a minute to wake up.
export default function Loading({ what = '' }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p>
      Loading{what && ` ${what}`}…
      {slow && <span className="meta"> The free server sleeps when idle and can take up to a minute to wake up.</span>}
    </p>
  );
}
