// First-run setup — lives OUTSIDE the (app) group on purpose: no sidebar, no
// topbar, no OS chrome until setup is done.
import Setup from '@/components/pages/Setup';

export const metadata = { title: 'HQ — Setup' };

export default function Page() {
  return <Setup />;
}
