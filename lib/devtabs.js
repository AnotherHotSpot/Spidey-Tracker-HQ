// The developer-tabs flag (Agent / Brain / Usage / Events in the sidebar).
//
// It used to be exported from components/Layout.jsx, which three unrelated
// files imported. Layout is now app/(app)/layout.jsx — a route file — and
// importing shared logic out of a route is the wrong direction, so it lives
// here instead.
//
// Client-only: the flag is localStorage, and Settings fires 'hq-devtabs' so the
// sidebar reacts without a reload. The typeof guard keeps it safe to import
// from anywhere, including code that may be evaluated on the server.
export const devTabsOn = () =>
  typeof window !== 'undefined' && localStorage.getItem('hq_dev_tabs') === '1';

export const DEV_TABS_EVENT = 'hq-devtabs';
