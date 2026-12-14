import type { SupabaseClient } from '@supabase/supabase-js';
import { discardClient, getClient, pinnedClient, watchSessionLoss } from './client';
import { sessionLost, type ClientLike, type Deps } from './service';

// The real dependencies of the account flows in the browser. Tests pass their own (fake server, memory storage).

const watched = new WeakSet<SupabaseClient>();

export function browserDeps(): Deps {
  const deps: Deps = {
    client: async () => {
      const c = await getClient();
      if (!watched.has(c)) {
        watched.add(c);
        watchSessionLoss(c, (lost) => void sessionLost(deps, lost).catch(() => undefined));
      }
      return c as unknown as ClientLike;
    },
    pinned: pinnedClient,
    discard: discardClient,
    storage: localStorage,
    registry: {},
    online: () => navigator.onLine,
    // The exact development redirect URL (allow-listed in the project): this page's origin and path, no query.
    redirectTo: () => `${location.origin}${location.pathname}`,
  };
  return deps;
}
