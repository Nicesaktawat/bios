'use client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return <main className="center-screen"><h1>Workspace unavailable</h1><p>Check that your account is provisioned and your coordination service is reachable.</p>
    <button className="button primary" onClick={reset}>Try again</button></main>;
}
