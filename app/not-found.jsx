import Link from 'next/link';
import { Card } from '@/components/ui/card';

// Without this, Next serves its stock 404 — a white/black page that breaks
// clean out of the ember theme. The old app had a styled "Not found" route
// (the ComingSoon component in App.jsx), so this keeps that behaviour.
export default function NotFound() {
  return (
    <div className="app">
      <div className="ember-glow" aria-hidden="true" />
      <main className="main">
        <div className="content">
          <section>
            <h1 className="page-title">Not found</h1>
            <Card className="text-muted-foreground">
              <p>That page doesn&rsquo;t exist.</p>
              <p>
                <Link className="inline-link" href="/">
                  Back to Today →
                </Link>
              </p>
            </Card>
          </section>
        </div>
      </main>
    </div>
  );
}
